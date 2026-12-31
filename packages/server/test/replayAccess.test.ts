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

it("sends each missed event's stored words byte for byte as parsing and writing it again would", async () => {
  const owner = await register("writer");
  const reader = await register("reader");
  const general = server.store.channels.byName("general")!.id;
  const seen = readyOf(await connect(reader.token, null)).seq;

  const send = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${owner.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status, await response.clone().text()).toBeLessThan(300);
    return response.status === 204 ? null : ((await response.json()) as any);
  };
  // Words JSON writes in more than one way: quotes, backslashes, control
  // characters, a lone surrogate, other scripts, emoji, and markup.
  const tricky = 'He said "hi" \\ back\n\ttab \u0001 \ud800 é 日本語 👩🏽‍💻 </script> \u2028';
  const first = await send("POST", `/api/channels/${general}/messages`, { text: tricky });
  await send("POST", `/api/channels/${general}/messages`, { text: "1e21 0.1 -0 2.50" });
  await send("PATCH", `/api/messages/${first.message.id}`, {
    text: `${tricky} (edited)`,
    expectedText: first.message.text,
  });
  await send("PUT", `/api/messages/${first.message.id}/reactions/tada`);
  const gone = await send("POST", `/api/channels/${general}/messages`, { text: "to be removed" });
  await send("DELETE", `/api/messages/${gone.message.id}`);

  const replayed = (await connect(reader.token, seen)).filter(
    (frame) => (JSON.parse(frame) as { type: string }).type === "event",
  );
  // What the replay sent before: each stored event parsed, then written out again.
  const rewritten = server.store
    .eventsSince(seen, reader.id)!
    .map((envelope) => JSON.stringify({ type: "event", envelope }));
  expect(rewritten.length).toBeGreaterThanOrEqual(5);
  expect(replayed).toEqual(rewritten);
});
