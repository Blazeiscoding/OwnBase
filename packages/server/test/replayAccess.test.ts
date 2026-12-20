import { afterAll, beforeAll, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ReadySnapshot } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * A reconnecting client names the last event it saw and is sent what it
 * missed (`Store.eventsSince`). Live fan-out is checked elsewhere; this checks
 * the replay: someone outside a private channel and a DM gets none of their
 * events, while the public ones from the same stretch do arrive.
 */

let server: WorkspaceServer;
let base: string;

beforeAll(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(async () => {
  await server.stop();
});

async function post(path: string, token: string | null, body: unknown) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBeLessThan(300);
  return (await response.json()) as any;
}

const register = async (handle: string) => {
  const data = await post("/api/auth/register", null, {
    handle,
    displayName: handle,
    password: "password123",
  });
  return { token: data.token as string, id: data.user.id as string };
};

/** Every frame from hello to `synced`, raw. */
function connect(token: string, lastSeq: number | null): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    const frames: string[] = [];
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error("no synced frame"));
    }, 5000);
    ws.on("open", () =>
      ws.send(JSON.stringify({ type: "hello", token, lastSeq, protocolVersion: PROTOCOL_VERSION })),
    );
    ws.on("message", (data) => {
      const frame = String(data);
      frames.push(frame);
      if ((JSON.parse(frame) as { type: string }).type === "synced") {
        clearTimeout(timer);
        ws.close();
        resolve(frames);
      }
    });
    ws.on("error", reject);
  });
}

const readyOf = (frames: string[]) =>
  frames.map((frame) => JSON.parse(frame) as ReadySnapshot).find((f) => f.type === "ready")!;

it("replays nothing from a private channel or DM to someone outside it", async () => {
  const owner = await register("owner");
  const insider = await register("insider");
  const outsider = await register("outsider");
  const general = server.store.channels.byName("general")!.id;

  const seen = readyOf(await connect(outsider.token, null)).seq;

  // While the outsider is away:
  const room = (
    await post("/api/channels", owner.token, {
      type: "private",
      name: "secret-room",
      memberIds: [insider.id],
    })
  ).channel.id as string;
  await post(`/api/channels/${room}/messages`, insider.token, { text: "SECRET plan" });
  const dm = (await post("/api/channels", owner.token, { type: "dm", memberIds: [insider.id] }))
    .channel.id as string;
  await post(`/api/channels/${dm}/messages`, owner.token, { text: "SECRET whisper" });
  await post(`/api/channels/${general}/messages`, owner.token, { text: "public hello" });

  const frames = await connect(outsider.token, seen);
  expect(readyOf(frames).replayFrom).toBe(seen);
  expect(frames.join("\n")).toContain("public hello");
  expect(
    ["SECRET", "secret-room", room, dm].filter((word) => frames.join("\n").includes(word)),
  ).toEqual([]);
});
