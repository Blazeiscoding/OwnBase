import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import {
  PROTOCOL_VERSION,
  type HuddleRing,
  type Message,
  type ServerToClient,
} from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { HUDDLE_GOING_AWAY_MS } from "../src/huddles/rooms.js";
import { moveableClock, passRing } from "./huddleClock.js";
import * as harness from "./harness.js";
import { closeSockets, startServer } from "./harness.js";

/**
 * Ringing for direct calls (E10): the first one into a direct message's
 * huddle rings everyone else in it, on every device, until each answers by
 * joining, declines, or has missed it; the caller leaving ends it too. A ring
 * nobody answered leaves a note in the conversation, as from the caller.
 */
let server: WorkspaceServer;
let base: string;
const sockets: WebSocket[] = [];

afterEach(async () => {
  vi.useRealTimers();
  closeSockets(sockets);
  await server?.stop();
});

async function start() {
  ({ server, base } = await startServer({
    dataDir: ":memory:",
  }));
}

async function request(path: string, token?: string, body?: unknown, method = "POST") {
  const { status, body: data } = await harness.request(base, path, { body, method, token });
  return { status, data };
}

async function register(handle: string) {
  return (
    await request("/api/auth/register", undefined, {
      handle,
      displayName: handle,
      password: "password123",
    })
  ).data as { token: string; user: { id: string } };
}

/** A direct message `owner` starts with these others. */
async function dm(owner: { token: string }, ...others: { user: { id: string } }[]) {
  const made = await request("/api/channels", owner.token, {
    type: others.length === 1 ? "dm" : "group_dm",
    memberIds: others.map((other) => other.user.id),
  });
  return made.data.channel.id as string;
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
  const send = (message: unknown) => ws.send(JSON.stringify(message));
  return {
    ws,
    frames,
    send,
    /** Waits for the server to have read everything sent before. */
    settle: async () => {
      const from = frames.length;
      send({ type: "ping" });
      await expect.poll(() => frames.slice(from).some((f) => f.type === "pong")).toBe(true);
    },
    rings: () =>
      frames.flatMap((f) =>
        f.type === "ephemeral" && f.event.type === "huddle.ring" ? [f.event.ring] : [],
      ),
    ready: () =>
      frames.find((f) => f.type === "ready") as Extract<ServerToClient, { type: "ready" }>,
  };
}

/** What a conversation holds, newest last. */
async function messages(channelId: string, token: string): Promise<Message[]> {
  return (await request(`/api/channels/${channelId}/messages`, token, undefined, "GET")).data
    .messages;
}

const last = (rings: HuddleRing[]) => rings.at(-1);

describe("a direct message's huddle", () => {
  it("rings the other person on every device, and tells the caller", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const carol = await register("carol");
    const channelId = await dm(alice, bob);
    const caller = await connect(alice.token);
    const laptop = await connect(bob.token);
    const phone = await connect(bob.token);
    const outsider = await connect(carol.token);
    expect(laptop.ready().huddleRings).toEqual([]);

    caller.send({ type: "huddle.join", channelId, requestId: "a" });
    for (const device of [laptop, phone, caller])
      await expect.poll(() => last(device.rings())?.ringing).toEqual([bob.user.id]);
    const ring = last(laptop.rings())!;
    expect(ring).toMatchObject({ channelId, callerId: alice.user.id, answered: [], declined: [] });
    expect(ring.endsAt - ring.startedAt).toBe(30_000);
    expect(server.huddles.ring(channelId)).toEqual(ring);
    await outsider.settle();
    expect(outsider.rings()).toEqual([]);
  });

  it("stops ringing on every device once answered on one, and leaves no note", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const channelId = await dm(alice, bob);
    const caller = await connect(alice.token);
    const laptop = await connect(bob.token);
    const phone = await connect(bob.token);
    caller.send({ type: "huddle.join", channelId, requestId: "a" });
    await expect.poll(() => phone.rings().length).toBe(1);

    laptop.send({ type: "huddle.join", channelId, requestId: "b" });
    for (const device of [laptop, phone, caller])
      await expect
        .poll(() => last(device.rings()))
        .toMatchObject({
          ringing: [],
          answered: [bob.user.id],
        });
    expect(server.huddles.ring(channelId)).toBeNull();
    expect(await messages(channelId, alice.token)).toEqual([]);
  });

  it("leaves a note as from the caller when nobody answers in time", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const channelId = await dm(alice, bob);
    const caller = await connect(alice.token);
    const callee = await connect(bob.token);
    moveableClock();
    caller.send({ type: "huddle.join", channelId, requestId: "a" });
    await expect.poll(() => callee.rings().length).toBe(1);

    // Still ringing for half a minute...
    await vi.advanceTimersByTimeAsync(29_000);
    await callee.settle();
    expect(callee.rings()).toHaveLength(1);
    // ...and missed after it.
    await passRing();
    await expect.poll(() => last(callee.rings())?.ringing).toEqual([]);
    await expect.poll(async () => (await messages(channelId, bob.token)).length).toBe(1);
    const [note] = await messages(channelId, bob.token);
    expect(note).toMatchObject({
      userId: alice.user.id,
      text: "Missed huddle",
      call: { kind: "missed" },
      threadRootId: null,
    });
    // Bob hears it as any message, so it can notify him.
    await expect
      .poll(() =>
        callee.frames.some(
          (f) =>
            f.type === "event" &&
            f.envelope.event.type === "message.created" &&
            f.envelope.event.message.id === note!.id,
        ),
      )
      .toBe(true);
    // The huddle goes on with Alice in it, and her note says what happened, not what she wrote.
    expect(server.huddles.participants(channelId)).toEqual([alice.user.id]);
    const edit = await request(
      `/api/messages/${note!.id}`,
      alice.token,
      { text: "Hello", expectedText: note!.text },
      "PATCH",
    );
    expect(edit).toMatchObject({ status: 409, data: { error: "call_not_editable" } });
  });

  it("goes on while the caller's page reloads, and stops five seconds after it is closed", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const channelId = await dm(alice, bob);
    const caller = await connect(alice.token);
    const callee = await connect(bob.token);
    moveableClock();
    caller.send({ type: "huddle.join", channelId, requestId: "join-1" });
    await expect.poll(() => callee.rings().length).toBe(1);

    caller.ws.close(1001);
    await expect.poll(() => server.gateway.isOnline(alice.user.id)).toBe(false);
    const page = await connect(alice.token);
    page.send({ type: "huddle.join", channelId, requestId: "join-1" });
    await page.settle();
    await vi.advanceTimersByTimeAsync(HUDDLE_GOING_AWAY_MS);
    await callee.settle();
    expect(callee.rings()).toHaveLength(1);
    expect(server.huddles.ring(channelId)?.ringing).toEqual([bob.user.id]);

    page.ws.close(1001);
    await expect.poll(() => server.gateway.isOnline(alice.user.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(HUDDLE_GOING_AWAY_MS);
    await expect.poll(() => last(callee.rings())?.ringing).toEqual([]);
    await expect.poll(async () => (await messages(channelId, bob.token)).length).toBe(1);
  });

  it("is in the snapshot of a device that connects while it rings, and gone after", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const channelId = await dm(alice, bob);
    const caller = await connect(alice.token);
    caller.send({ type: "huddle.join", channelId, requestId: "a" });
    await expect.poll(() => caller.rings().length).toBe(1);

    const late = await connect(bob.token);
    expect(late.ready().huddleRings).toEqual([
      expect.objectContaining({ channelId, callerId: alice.user.id, ringing: [bob.user.id] }),
    ]);
    const callersOther = await connect(alice.token);
    expect(callersOther.ready().huddleRings).toHaveLength(1);
    // Someone outside the conversation is not told of it.
    const carol = await register("carol");
    expect((await connect(carol.token)).ready().huddleRings).toEqual([]);

    late.send({ type: "huddle.decline", channelId });
    await expect.poll(() => last(late.rings())?.ringing).toEqual([]);
    expect((await connect(bob.token)).ready().huddleRings).toEqual([]);
  });
});

describe("a group direct message's huddle", () => {
  it("rings everyone in it but bots, and goes on for the others as one answers", async () => {
    await start();
    const alice = await register("alice");
    const bob = await register("bob");
    const carol = await register("carol");
    const bot = server.store.apps.createBotUser("helper", "Helper", "x", "y");
    const channelId = await dm(alice, bob, carol, { user: { id: bot.id } });
    const caller = await connect(alice.token);
    const bobs = await connect(bob.token);
    const carols = await connect(carol.token);

    moveableClock();
    caller.send({ type: "huddle.join", channelId, requestId: "a" });
    await expect
      .poll(() => [...(last(carols.rings())?.ringing ?? [])].sort())
      .toEqual([bob.user.id, carol.user.id].sort());

    bobs.send({ type: "huddle.join", channelId, requestId: "b" });
    await expect
      .poll(() => last(carols.rings()))
      .toMatchObject({
        ringing: [carol.user.id],
        answered: [bob.user.id],
      });
    // Carol never answers. Someone did, so the call happened: no note.
    await passRing();
    await expect.poll(() => last(caller.rings())?.ringing).toEqual([]);
    await new Promise((settled) => setTimeout(settled, 100));
    expect(await messages(channelId, alice.token)).toEqual([]);
  });
});
