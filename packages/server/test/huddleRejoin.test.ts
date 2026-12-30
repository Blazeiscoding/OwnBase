import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { SESSION_TTL_MS } from "../src/auth.js";
import { LastDevices } from "../src/huddles/lastDevice.js";
import { HUDDLE_GOING_AWAY_MS } from "../src/huddles/rooms.js";
import { moveableClock, passGrace } from "./huddleClock.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/**
 * A place in a huddle belongs to the device in the call. When that device's
 * connection drops, the place waits for it a while, so a blip or a restarted
 * socket does not end the call for everyone; it moves when the person joins
 * from another device, and goes at once when the device is signed out. Going
 * on with the call after a drop asks with a `rejoin-` id, as every released
 * app does, and is told to nobody; joining afresh is told as leaving and
 * coming back, so the others connect again.
 */
let server: WorkspaceServer;
let base: string;
const sockets: WebSocket[] = [];

afterEach(async () => {
  vi.useRealTimers();
  closeSockets(sockets);
  await server?.stop();
});

async function start(dataDir = ":memory:") {
  ({ server, base } = await startServer({ dataDir }));
}

async function request(path: string, token?: string, body?: unknown) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await response.json()) as any;
}

async function register(handle: string) {
  return (await request("/api/auth/register", undefined, {
    handle,
    displayName: handle,
    password: "password123",
  })) as { token: string; user: { id: string } };
}

/** Another sign-in for the same person, as a second device has. */
async function signIn(handle: string) {
  return (await request("/api/auth/login", undefined, { handle, password: "password123" })) as {
    token: string;
  };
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
  const settle = async () => {
    const from = frames.length;
    ws.send(JSON.stringify({ type: "ping" }));
    await expect.poll(() => frames.slice(from).some((f) => f.type === "pong")).toBe(true);
  };
  const events = (type: string) =>
    frames.flatMap((f) => (f.type === "ephemeral" && f.event.type === type ? [f.event] : []));
  const send = (message: object) => ws.send(JSON.stringify(message));
  /** Asks for the place in #general, and waits for the answer. */
  const join = async (requestId: string) => {
    send({ type: "huddle.join", channelId: general(), requestId });
    await settle();
  };
  return { ws, frames, settle, events, send, join };
}

const general = () => server.store.channels.byName("general")!.id;

/** Alice and Bob in #general's huddle, each on one device. */
async function call() {
  const alice = await register("alice");
  const bob = await register("bob");
  const a = await connect(alice.token);
  const b = await connect(bob.token);
  a.send({ type: "huddle.join", channelId: general(), requestId: "a1" });
  await a.settle();
  b.send({ type: "huddle.join", channelId: general(), requestId: "b1" });
  await b.settle();
  await a.settle();
  expect(server.huddles.participants(general()).sort()).toEqual(
    [alice.user.id, bob.user.id].sort(),
  );
  return { alice, bob, a, b };
}

describe("a place in a huddle when its device's connection drops", () => {
  it("waits for the device to come back, and the others hear nothing of it", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    const rosters = a.events("huddle.participants").length;

    b.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    await a.settle();
    expect(server.huddles.participants(general()).sort()).toEqual(
      [alice.user.id, bob.user.id].sort(),
    );

    // Back on a new socket, Bob goes on and has his place without a word to the room.
    const back = await connect(bob.token);
    await back.join("rejoin-1-1");
    expect(back.events("huddle.join.result")).toContainEqual(
      expect.objectContaining({ requestId: "rejoin-1-1", accepted: true }),
    );
    await a.settle();
    expect(a.events("huddle.participants")).toHaveLength(rosters);
    expect(server.huddles.calls.entries(() => true)).toContainEqual(
      expect.objectContaining({
        userId: bob.user.id,
        kind: "joined",
        reason: "came back after a lost connection",
      }),
    );

    // And the call goes on: Alice's offer reaches the device that came back.
    a.send({
      type: "huddle.signal",
      channelId: general(),
      to: bob.user.id,
      signal: { kind: "offer", sdp: "v=0" },
    });
    await expect.poll(() => back.events("huddle.signal")).toHaveLength(1);

    // Nor when the app replaces a connection that the server still has open.
    const again = await connect(bob.token);
    await again.join("rejoin-1-2");
    back.ws.close();
    await expect.poll(() => back.ws.readyState).toBe(WebSocket.CLOSED);
    await a.settle();
    expect(again.events("huddle.join.result")).toHaveLength(1);
    expect(again.events("huddle.moved")).toEqual([]);
    expect(a.events("huddle.participants")).toHaveLength(rosters);
  });

  it("is given up when the device does not come back in time, and the others are told", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    moveableClock();
    b.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    // Kept for half a minute...
    await vi.advanceTimersByTimeAsync(29_000);
    await a.settle();
    expect(server.huddles.participants(general())).toHaveLength(2);
    // ...and given up after it.
    await passGrace();
    await expect
      .poll(() => a.events("huddle.participants").at(-1))
      .toEqual({ type: "huddle.participants", channelId: general(), userIds: [alice.user.id] });
    expect(server.huddles.calls.entries(() => true).at(-1)).toMatchObject({
      userId: bob.user.id,
      kind: "left",
      reason: "disconnected",
    });

    // It may still go on with the call when it does come back.
    const back = await connect(bob.token);
    await back.join("rejoin-1-1");
    expect(back.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
    expect(server.huddles.participants(general())).toEqual([alice.user.id, bob.user.id]);
  });

  it("is given again after the server restarted", async () => {
    const dir = tempDir("rejoin");
    try {
      await start(dir);
      const { bob } = await call();
      await server.stop();
      await start(dir);
      const back = await connect(bob.token);
      await back.join("rejoin-1-1");
      expect(back.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
      expect(server.huddles.participants(general())).toEqual([bob.user.id]);
    } finally {
      await server.stop();
      removeDir(dir);
    }
  });
});

describe("a place in a huddle when its page goes away", () => {
  it("is given up after five seconds, since the page said so as it closed", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    moveableClock();
    b.ws.close(1001);
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(HUDDLE_GOING_AWAY_MS - 1_500);
    await a.settle();
    expect(server.huddles.participants(general())).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect
      .poll(() => a.events("huddle.participants").at(-1))
      .toMatchObject({ userIds: [alice.user.id] });
  });

  it("stays for everyone a proxy closed at once, when their apps come back", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    moveableClock();
    for (const c of [a, b]) c.ws.close(1001);
    for (const { user } of [alice, bob])
      await expect.poll(() => server.gateway.isOnline(user.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(HUDDLE_GOING_AWAY_MS - 3_000);
    const back = [await connect(alice.token), await connect(bob.token)];
    for (const c of back) await c.join("rejoin-1-1");
    await passGrace();
    for (const c of back) {
      await c.settle();
      expect(c.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
      expect(c.events("huddle.participants")).toEqual([]);
    }
    expect(server.huddles.participants(general())).toEqual([alice.user.id, bob.user.id]);
  });
});

describe("a place in a huddle when the person joins it afresh", () => {
  it("is told to everyone as leaving and coming back, once, with what they had in it", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    // Four more, so every one of the others has a connection to make again.
    const more = [];
    for (const handle of ["carol", "dave", "erin", "frank"]) {
      const person = await register(handle);
      const c = await connect(person.token);
      await c.join("join-1");
      more.push({ ...c, id: person.user.id });
    }
    b.send({ type: "huddle.hand", channelId: general(), raised: true });
    await b.settle();
    const everyone = [alice.user.id, bob.user.id, ...more.map((c) => c.id)];
    const others = [a, ...more];
    for (const c of others) await c.settle();
    const before = others.map((c) => c.events("huddle.participants").length);

    // Bob's page is loaded again: it has none of the connections the last one had.
    b.ws.close(1001);
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    const page = await connect(bob.token);
    await page.join("join-1");
    for (const [i, c] of others.entries()) {
      await c.settle();
      expect(c.events("huddle.participants").slice(before[i])).toEqual([
        expect.objectContaining({ userIds: everyone.filter((id) => id !== bob.user.id) }),
        expect.objectContaining({ userIds: everyone, hands: [bob.user.id] }),
      ]);
    }
    expect(page.events("huddle.join.result")).toMatchObject([
      { accepted: true, hands: [bob.user.id] },
    ]);
  });

  it("is told to nobody while they are alone in it", async () => {
    await start();
    const { a, b } = await call();
    a.send({ type: "huddle.leave", channelId: general() });
    await a.settle();
    await b.settle();
    const rosters = a.events("huddle.participants").length;
    const phone = await connect((await signIn("bob")).token);
    await phone.join("join-1");
    await a.settle();
    expect(phone.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
    expect(a.events("huddle.participants")).toHaveLength(rosters);
  });
});

describe("a place in a huddle when the person joins from another device", () => {
  it("stays there when the first device's connection returns, and says so to it", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    b.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    const phone = await connect((await signIn("bob")).token);
    await phone.join("join-1");
    await a.settle();
    const rosters = a.events("huddle.participants").length;

    const laptop = await connect(bob.token);
    await laptop.join("rejoin-1-1");
    expect(laptop.events("huddle.moved")).toEqual([{ type: "huddle.moved", channelId: general() }]);
    expect(laptop.events("huddle.join.result")).toEqual([]);
    await phone.settle();
    expect(phone.events("huddle.moved")).toEqual([]);
    await a.settle();
    expect(a.events("huddle.participants")).toHaveLength(rosters);
    // The phone still has the call.
    a.send({
      type: "huddle.signal",
      channelId: general(),
      to: bob.user.id,
      signal: { kind: "offer", sdp: "v=0" },
    });
    await expect.poll(() => phone.events("huddle.signal")).toHaveLength(1);
    expect(server.huddles.participants(general())).toEqual([alice.user.id, bob.user.id]);

    // Joining there again, rather than going on, does move it back.
    await laptop.join("join-2");
    await phone.settle();
    expect(laptop.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
    expect(phone.events("huddle.moved")).toHaveLength(1);
  });

  it("is not given to the first device again once they left on the other", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    b.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    const phone = await connect((await signIn("bob")).token);
    await phone.join("join-1");
    phone.send({ type: "huddle.leave", channelId: general() });
    await phone.settle();
    await a.settle();
    const rosters = a.events("huddle.participants").length;

    const laptop = await connect(bob.token);
    await laptop.join("rejoin-1-1");
    expect(laptop.events("huddle.moved")).toEqual([{ type: "huddle.moved", channelId: general() }]);
    expect(laptop.events("huddle.join.result")).toEqual([]);
    await a.settle();
    expect(a.events("huddle.participants")).toHaveLength(rosters);
    expect(server.huddles.participants(general())).toEqual([alice.user.id]);

    // Pressing Join there lets them in, and from then on it may go on after a drop.
    await laptop.join("join-2");
    laptop.ws.terminate();
    const back = await connect(bob.token);
    await back.join("rejoin-2-1");
    expect(back.events("huddle.join.result")).toMatchObject([{ accepted: true }]);
    expect(back.events("huddle.moved")).toEqual([]);
    expect(server.huddles.participants(general())).toEqual([alice.user.id, bob.user.id]);
  });

  it("does not start the call again for the first device after everyone left", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    moveableClock();
    // The laptop is away so long that its place goes before the phone joins,
    // and the phone's goes because it is never heard from again.
    b.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    await passGrace();
    expect(server.huddles.participants(general())).toEqual([alice.user.id]);
    const phone = await connect((await signIn("bob")).token);
    await phone.join("join-1");
    a.send({ type: "huddle.leave", channelId: general() });
    phone.ws.terminate();
    await expect.poll(() => server.gateway.isOnline(bob.user.id)).toBe(false);
    await passGrace();
    expect(server.huddles.participants(general())).toEqual([]);

    const laptop = await connect(bob.token);
    await laptop.join("rejoin-1-1");
    expect(laptop.events("huddle.moved")).toHaveLength(1);
    expect(server.huddles.participants(general())).toEqual([]);
  });

  it("is remembered once for each person and call, until no earlier sign-in can be left", () => {
    let now = 0;
    const last = new LastDevices(() => now);
    for (let i = 0; i < 100; i++) last.joined("general", "bob", `session-${i}`);
    expect(last.size).toBe(1);
    now = SESSION_TTL_MS - 1;
    last.joined("general", "alice", "hers");
    expect(last.movedFrom("general", "bob", "session-1")).toBe(true);
    now = SESSION_TTL_MS;
    last.joined("random", "alice", "hers");
    expect(last.size).toBe(2);
    expect(last.movedFrom("general", "bob", "session-1")).toBe(false);
  });

  it("moves there, tells the first device, and does not let it end the call", async () => {
    await start();
    const { alice, bob, a, b } = await call();
    const rosters = a.events("huddle.participants").length;
    const phone = await connect((await signIn("bob")).token);
    phone.send({ type: "huddle.join", channelId: general(), requestId: "p1" });
    await phone.settle();
    await b.settle();
    expect(b.events("huddle.moved")).toEqual([{ type: "huddle.moved", channelId: general() }]);
    expect(phone.events("huddle.moved")).toEqual([]);

    // The first device leaving, as an older client would on its way out, changes nothing.
    b.send({ type: "huddle.leave", channelId: general() });
    await b.settle();
    await a.settle();
    expect(server.huddles.participants(general()).sort()).toEqual(
      [alice.user.id, bob.user.id].sort(),
    );
    // Alice heard Bob go and come back as he moved, and nothing since.
    expect(a.events("huddle.participants").slice(rosters)).toMatchObject([
      { userIds: [alice.user.id] },
      { userIds: [alice.user.id, bob.user.id] },
    ]);

    // Signals go to the phone only, and only the phone may send them.
    a.send({
      type: "huddle.signal",
      channelId: general(),
      to: bob.user.id,
      signal: { kind: "offer", sdp: "v=0" },
    });
    await expect.poll(() => phone.events("huddle.signal")).toHaveLength(1);
    b.send({
      type: "huddle.signal",
      channelId: general(),
      to: alice.user.id,
      signal: { kind: "answer", sdp: "v=0" },
    });
    await b.settle();
    await a.settle();
    expect(a.events("huddle.signal")).toEqual([]);

    // The phone leaving ends Bob's place.
    phone.send({ type: "huddle.leave", channelId: general() });
    await expect.poll(() => server.huddles.participants(general())).toEqual([alice.user.id]);
  });
});

describe("what one side of a huddle says it is sending", () => {
  it("is passed on whole, the share's sound and being deafened included", async () => {
    await start();
    const { bob, a, b } = await call();
    a.send({
      type: "huddle.signal",
      channelId: general(),
      to: bob.user.id,
      signal: {
        kind: "media",
        camera: false,
        screen: true,
        muted: true,
        deafened: true,
        screenSound: true,
        view: { camera: 360, screen: 0 },
      },
    });
    await expect.poll(() => b.events("huddle.signal")).toHaveLength(1);
    expect(b.events("huddle.signal")[0]).toMatchObject({
      signal: {
        kind: "media",
        camera: false,
        screen: true,
        muted: true,
        deafened: true,
        screenSound: true,
      },
    });
  });
});
