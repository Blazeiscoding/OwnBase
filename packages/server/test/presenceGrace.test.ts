import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import { OFFLINE_WAIT_MS } from "../src/gateway.js";
import type { WorkspaceServer } from "../src/server.js";
import { closeSockets, startServer } from "./harness.js";

/**
 * Someone whose connection drops is told offline only if they are not back
 * within `OFFLINE_WAIT_MS`. A reconnect used to tell every device twice,
 * offline and then online; when a network or proxy dropped everyone at once,
 * that was a frame for every pair of people, twice.
 */
let server: WorkspaceServer;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  ({ server, base } = await startServer({ dataDir: ":memory:" }));
});

afterEach(async () => {
  vi.useRealTimers();
  closeSockets(sockets);
  await server.stop();
});

async function person(handle: string) {
  const response = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  return (await response.json()) as { token: string; user: { id: string } };
}

async function connect(token: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return { frames, ws };
}

const presenceOf = (frames: ServerToClient[], userId: string) =>
  frames.flatMap((f) =>
    f.type === "ephemeral" && f.event.type === "presence" && f.event.userId === userId
      ? [f.event.presence]
      : [],
  );

const snapshotPresence = (frames: ServerToClient[]) => {
  const ready = frames.find((f) => f.type === "ready");
  return ready?.type === "ready" ? ready.presence : {};
};

describe("presence when a connection drops", () => {
  it("tells nobody about someone who is back within the wait", async () => {
    const sam = await person("sam");
    const kim = await person("kim");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const watcher = await connect(sam.token);
    const first = await connect(kim.token);
    vi.advanceTimersByTime(1000);
    await expect.poll(() => presenceOf(watcher.frames, kim.user.id)).toEqual(["online"]);

    first.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(kim.user.id)).toBe(false);
    // A device connecting meanwhile is shown her as everyone else still sees her.
    const meanwhile = await connect(sam.token);
    expect(snapshotPresence(meanwhile.frames)[kim.user.id]).toBe("online");
    vi.advanceTimersByTime(OFFLINE_WAIT_MS / 2);
    await connect(kim.token);
    vi.advanceTimersByTime(OFFLINE_WAIT_MS * 2);

    // The watcher's ping is answered after anything sent before it.
    const pongs = () => watcher.frames.filter((f) => f.type === "pong").length;
    watcher.ws.send(JSON.stringify({ type: "ping" }));
    await expect.poll(pongs).toBe(1);
    expect(presenceOf(watcher.frames, kim.user.id)).toEqual(["online"]);
    expect(presenceOf(meanwhile.frames, kim.user.id)).toEqual([]);
  });

  it("tells everyone once the wait is over", async () => {
    const sam = await person("sam");
    const kim = await person("kim");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const watcher = await connect(sam.token);
    const device = await connect(kim.token);
    vi.advanceTimersByTime(1000);
    await expect.poll(() => presenceOf(watcher.frames, kim.user.id)).toEqual(["online"]);

    device.ws.close();
    await expect.poll(() => server.gateway.isOnline(kim.user.id)).toBe(false);
    vi.advanceTimersByTime(OFFLINE_WAIT_MS - 100);
    expect(presenceOf(watcher.frames, kim.user.id)).toEqual(["online"]);
    vi.advanceTimersByTime(200);
    await expect.poll(() => presenceOf(watcher.frames, kim.user.id)).toEqual(["online", "offline"]);
    // Gone for good: a device connecting now does not list her.
    const later = await connect(sam.token);
    expect(snapshotPresence(later.frames)[kim.user.id]).toBeUndefined();

    // Back later, she is told online again.
    await connect(kim.token);
    vi.advanceTimersByTime(1000);
    await expect
      .poll(() => presenceOf(watcher.frames, kim.user.id))
      .toEqual(["online", "offline", "online"]);
  });
});
