import { request } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * A connect starts with a snapshot of the workspace, mostly names and ids,
 * which compresses to a small part of its size. Clients that offer
 * compression get it for frames that large; one that does not still gets
 * every frame as it is.
 */
let server: WorkspaceServer;
let base: string;
let token: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  const response = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
  });
  token = ((await response.json()) as { token: string }).token;
  for (let i = 0; i < 400; i++)
    server.store.people.create({
      handle: `person${i}`,
      displayName: `Person number ${i}`,
      passwordHash: "test-hash-not-a-credential",
      salt: "test-salt",
      role: "member",
    });
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server.stop();
});

async function ready(perMessageDeflate: boolean) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws", { perMessageDeflate });
  sockets.push(ws);
  const frames: { text: string; message: ServerToClient }[] = [];
  ws.on("message", (raw) => {
    const text = String(raw);
    frames.push({ text, message: JSON.parse(text) as ServerToClient });
  });
  await new Promise<void>((resolve) => ws.on("open", () => resolve()));
  ws.send(
    JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
  );
  await expect.poll(() => frames.some((f) => f.message.type === "synced")).toBe(true);
  const snapshot = frames.find((f) => f.message.type === "ready")!;
  return { ws, snapshot, received: (ws as unknown as { _socket: { bytesRead: number } })._socket };
}

describe("socket compression", () => {
  it("compresses the snapshot for a client that offers it", async () => {
    const { ws, snapshot, received } = await ready(true);
    expect(ws.extensions).toContain("permessage-deflate");
    expect(snapshot.message.type === "ready" && snapshot.message.users).toHaveLength(401);
    const size = Buffer.byteLength(snapshot.text);
    expect(size).toBeGreaterThan(64 * 1024);
    expect(received.bytesRead).toBeLessThan(size / 4);
  });

  it("sends every frame as it is to a client that does not", async () => {
    const { ws, snapshot, received } = await ready(false);
    expect(ws.extensions).toBe("");
    const size = Buffer.byteLength(snapshot.text);
    expect(received.bytesRead).toBeGreaterThan(size);
  });

  // A snapshot past the slow-reader limit, as about 9,500 people's is, sits
  // queued while it is compressed. The frame after it must not take that for
  // a reader that cannot keep up and close the socket.
  it("sends a snapshot larger than the slow-reader limit", async () => {
    for (let i = 0; i < 400; i++)
      server.store.people.create({
        handle: `long${i}`,
        displayName: `Long name ${i} `.repeat(500),
        passwordHash: "test-hash-not-a-credential",
        salt: "test-salt",
        role: "member",
      });
    const { snapshot } = await ready(true);
    expect(Buffer.byteLength(snapshot.text)).toBeGreaterThan(2 * 1024 * 1024);
    expect(snapshot.message.type === "ready" && snapshot.message.users).toHaveLength(801);
  });

  // Firefox offers compression with no parameters, Chrome says it can use a
  // smaller window: each must still connect, and get compression.
  it.each([
    ["Firefox", "permessage-deflate"],
    ["Chrome", "permessage-deflate; client_max_window_bits"],
  ])("accepts the offer %s makes", async (_browser, offer) => {
    const accepted = await new Promise<{ status: number; extensions: string | undefined }>(
      (resolve, reject) => {
        const req = request(`${base}/ws`, {
          headers: {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            "sec-websocket-extensions": offer,
          },
        });
        req.on("upgrade", (response, socket) => {
          socket.destroy();
          resolve({
            status: response.statusCode!,
            extensions: response.headers["sec-websocket-extensions"],
          });
        });
        req.on("response", (response) =>
          resolve({ status: response.statusCode!, extensions: undefined }),
        );
        req.on("error", reject);
        req.end();
      },
    );
    expect(accepted.status).toBe(101);
    expect(accepted.extensions).toMatch(/^permessage-deflate/);
  });
});
