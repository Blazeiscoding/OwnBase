import { request } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { closeSockets, startServer } from "./harness.js";

/**
 * What a fan-out costs in writes to the network (J19). With 200 people, every
 * frame to every socket was a write of its own, the largest part of the
 * server's work; frames to one socket in one turn now go out as one write.
 */
let server: WorkspaceServer;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  ({ server, base } = await startServer({
    dataDir: ":memory:",
  }));
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
  // The server's end of this connection is the socket whose far port is ours.
  const port = (ws as unknown as { _socket: Socket })._socket.localPort ?? -1;
  return { frames, port, ws };
}

/** Each write a server-side socket makes to the network, by the port of the far end. */
function writes() {
  const by = new Map<number, number>();
  const order: number[] = [];
  const count = function (this: Socket) {
    const port = this.remotePort;
    if (port === undefined) return;
    by.set(port, (by.get(port) ?? 0) + 1);
    order.push(port);
  };
  const writev = Socket.prototype._writev!;
  const write = Socket.prototype._write;
  vi.spyOn(Socket.prototype, "_writev").mockImplementation(function (this: Socket, ...args) {
    count.call(this);
    return writev.apply(this, args);
  });
  vi.spyOn(Socket.prototype, "_write").mockImplementation(function (this: Socket, ...args) {
    count.call(this);
    return write.apply(this, args);
  });
  return Object.assign(by, { order });
}

/** Posts a message over a connection of its own; resolves with its local port once answered. */
function post(token: string, channelId: string, text: string) {
  return new Promise<number>((resolve, reject) => {
    let port = -1;
    const body = JSON.stringify({ text });
    const req = request(
      `${base}/api/channels/${channelId}/messages`,
      {
        method: "POST",
        agent: false,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on("end", () =>
          res.statusCode === 201 ? resolve(port) : reject(new Error(String(res.statusCode))),
        );
      },
    );
    req.on("socket", (socket) => socket.on("connect", () => (port = socket.localPort ?? -1)));
    req.on("error", reject);
    req.end(body);
  });
}

describe("frames to one socket in one turn", () => {
  it("leave before the answer to the request that made them", async () => {
    // A client takes the answer to its own change as coming after the change's
    // events, as it always did; held frames go out before any answer.
    const sam = await person("sam");
    const kim = await person("kim");
    const { frames, port } = await connect(sam.token);
    const general = server.store.channels.byName("general")!.id;
    const counted = writes();
    const answeredOn = await post(kim.token, general, "Lunch at noon?");
    await expect
      .poll(() =>
        frames.some((f) => f.type === "event" && f.envelope.event.type === "message.created"),
      )
      .toBe(true);
    const event = counted.order.indexOf(port);
    const answer = counted.order.indexOf(answeredOn);
    expect(event).toBeGreaterThanOrEqual(0);
    expect(answer).toBeGreaterThanOrEqual(0);
    expect(event).toBeLessThan(answer);
  });

  it("reach the network as one write", async () => {
    const sam = await person("sam");
    const { frames, port } = await connect(sam.token);
    const before = frames.length;
    const counted = writes();

    // Three fan-outs in the same turn, as a burst of typing or presence makes.
    for (const presence of ["away", "online", "away"] as const)
      server.gateway.tellEveryone({ type: "presence", userId: sam.user.id, presence });

    await expect.poll(() => frames.length - before).toBe(3);
    expect(counted.get(port)).toBe(1);
  });

  it("wait a moment when they only say who is typing or idle, and go before whatever follows", async () => {
    const sam = await person("sam");
    const kim = await person("kim");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { frames, port } = await connect(sam.token);
    const { ws } = await connect(kim.token);
    const general = server.store.channels.byName("general")!.id;
    // Kim's connection is told about her own notices too, which shows they were made.
    const said = async (message: object, pings: number) => {
      ws.send(JSON.stringify(message));
      ws.send(JSON.stringify({ type: "ping" }));
      await expect.poll(() => pongs.length).toBe(pings);
    };
    const pongs: unknown[] = [];
    ws.on("message", (raw) => {
      if (String(raw) === '{"type":"pong"}') pongs.push(raw);
    });
    const kinds = () =>
      frames.flatMap((f) =>
        f.type === "ephemeral" && f.event.type !== "mentions"
          ? [f.event.type]
          : f.type === "event"
            ? [f.envelope.event.type]
            : [],
      );
    // Kim coming online, and Sam before, waited too.
    vi.advanceTimersByTime(1000);
    await expect.poll(kinds).toEqual(["presence", "presence"]);
    const before = kinds().length;
    const since = () => kinds().slice(before);
    const counted = writes();

    await said({ type: "typing", channelId: general }, 1);
    await said({ type: "idle", idle: true }, 2);
    expect(counted.get(port)).toBeUndefined();

    // A message does not wait, and what was said before it does not come after it.
    await post(kim.token, general, "Lunch at noon?");
    await expect.poll(since).toEqual(["typing", "presence", "message.created"]);
    expect(counted.get(port)).toBe(1);

    // With nothing to go along with, the wait ends by itself.
    await said({ type: "typing", channelId: general }, 3);
    expect(counted.get(port)).toBe(1);
    vi.advanceTimersByTime(1000);
    await expect.poll(since).toEqual(["typing", "presence", "message.created", "typing"]);
    expect(counted.get(port)).toBe(2);
  });
});
