import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { moveableClock, passGrace } from "./huddleClock.js";
import * as harness from "./harness.js";
import { closeSockets, startServer } from "./harness.js";

let server: WorkspaceServer;
let base: string;
const sockets: WebSocket[] = [];

afterEach(async () => {
  vi.useRealTimers();
  closeSockets(sockets);
  await server?.stop();
});

async function start(burst: number) {
  ({ server, base } = await startServer({
    dataDir: ":memory:",
    rateLimits: { ephemeral: { burst, perMinute: 1 } },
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
  const participants = () =>
    frames.flatMap((f) =>
      f.type === "ephemeral" && f.event.type === "huddle.participants" ? [f.event] : [],
    );
  return { ws, frames, settle, participants };
}

describe("huddle transition admission", () => {
  it("bounds an alternating join/leave burst while always permitting departure", async () => {
    await start(1);
    const person = await register("caller");
    const observer = await register("observer");
    const sender = await connect(person.token);
    const reader = await connect(observer.token);
    const channelId = server.store.channels.byName("general")!.id;

    for (let i = 0; i < 20; i++) {
      sender.ws.send(JSON.stringify({ type: "huddle.join", channelId, requestId: `join-${i}` }));
      sender.ws.send(JSON.stringify({ type: "huddle.leave", channelId }));
    }
    await sender.settle();
    await reader.settle();

    expect(reader.participants().map((event) => event.userIds)).toEqual([[person.user.id], []]);
    expect(server.huddles.participants(channelId)).toEqual([]);
    expect(sender.ws.readyState).toBe(WebSocket.OPEN);
    const results = sender.frames.flatMap((frame) =>
      frame.type === "ephemeral" && frame.event.type === "huddle.join.result" ? [frame.event] : [],
    );
    expect(results).toHaveLength(20);
    expect(results[0]).toMatchObject({ requestId: "join-0", accepted: true });
    expect(results[1]).toMatchObject({ requestId: "join-1", accepted: false });
    expect(results[1]).toHaveProperty("retryAfterMs");
    expect(results.slice(1).every((result) => !result.accepted)).toBe(true);
    expect(results.map((result) => result.requestId)).toEqual(
      Array.from({ length: 20 }, (_, i) => `join-${i}`),
    );
    expect(
      reader.frames.some(
        (frame) => frame.type === "ephemeral" && frame.event.type === "huddle.join.result",
      ),
    ).toBe(false);
  });

  it("coalesces duplicate joins and shares the admission across one person's sockets", async () => {
    await start(2);
    const person = await register("caller");
    const sender = await connect(person.token);
    const otherDevice = await connect(person.token);
    const firstChannel = server.store.channels.byName("general")!.id;
    const secondChannel = (
      await request("/api/channels", person.token, { type: "public", name: "second-room" })
    ).data.channel.id;

    sender.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: firstChannel, requestId: "first" }),
    );
    for (let i = 0; i < 20; i++) {
      sender.ws.send(
        JSON.stringify({
          type: "huddle.join",
          channelId: firstChannel,
          requestId: `duplicate-${i}`,
        }),
      );
    }
    await sender.settle();
    otherDevice.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: secondChannel, requestId: "join-1" }),
    );
    await otherDevice.settle();
    sender.ws.send(JSON.stringify({ type: "huddle.leave", channelId: firstChannel }));
    sender.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: firstChannel, requestId: "join-2" }),
    );
    await sender.settle();
    await otherDevice.settle();

    expect(server.huddles.participants(firstChannel)).toEqual([]);
    expect(server.huddles.participants(secondChannel)).toEqual([person.user.id]);
    expect(otherDevice.participants()).toHaveLength(3);
    const results = sender.frames.flatMap((frame) =>
      frame.type === "ephemeral" && frame.event.type === "huddle.join.result" ? [frame.event] : [],
    );
    expect(results).toHaveLength(22);
    expect(results.slice(0, 21).every((result) => result.accepted)).toBe(true);
    // Joining again after leaving spends an admission, and both are spent.
    expect(results[21]).toMatchObject({ requestId: "join-2", accepted: false });
    // Its own answer only, none of the sender's.
    expect(
      otherDevice.frames.filter(
        (frame) => frame.type === "ephemeral" && frame.event.type === "huddle.join.result",
      ),
    ).toHaveLength(1);
    otherDevice.ws.send(JSON.stringify({ type: "huddle.leave", channelId: secondChannel }));
    await otherDevice.settle();
    expect(server.huddles.participants(secondChannel)).toEqual([]);
  });

  it("rations joining afresh from another device, but not going on after a drop", async () => {
    await start(2);
    const person = await register("caller");
    const other = await register("observer");
    const channelId = server.store.channels.byName("general")!.id;
    const laptop = await connect(person.token);
    const phone = await connect(person.token);
    const reader = await connect(other.token);
    const join = async (device: Awaited<ReturnType<typeof connect>>, requestId: string) => {
      device.ws.send(JSON.stringify({ type: "huddle.join", channelId, requestId }));
      await device.settle();
      await reader.settle();
      return device.frames
        .flatMap((frame) => (frame.type === "ephemeral" ? [frame.event] : []))
        .findLast((event) => event.type === "huddle.join.result" || event.type === "huddle.moved");
    };
    expect(await join(reader, "join-1")).toMatchObject({ accepted: true });
    expect(await join(laptop, "join-1")).toMatchObject({ accepted: true });
    // The second and last of this person's admissions.
    expect(await join(phone, "join-1")).toMatchObject({ accepted: true });
    const told = reader.participants().length;

    // Refused, the call stays where it was: nobody is told, and the phone keeps it.
    expect(await join(laptop, "join-2")).toMatchObject({ requestId: "join-2", accepted: false });
    expect(reader.participants()).toHaveLength(told);
    await phone.settle();
    expect(phone.frames.at(-1)).toEqual({ type: "pong" });
    expect(server.huddles.participants(channelId)).toEqual([other.user.id, person.user.id]);

    // Its connection drops and returns as often as it likes, with nothing left to spend.
    for (let i = 1; i <= 5; i++) {
      const back = await connect(person.token);
      expect(await join(back, `rejoin-1-${i}`)).toMatchObject({ accepted: true });
    }
    expect(reader.participants()).toHaveLength(told);
  });

  it("cleans an exhausted participant on access revocation and closes without a ghost", async () => {
    await start(1);
    const owner = await register("owner");
    const member = await register("member");
    const room = (
      await request("/api/channels", owner.token, {
        type: "private",
        name: "private-room",
        memberIds: [member.user.id],
      })
    ).data.channel;
    const caller = await connect(member.token);
    caller.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: room.id, requestId: "initial" }),
    );
    await caller.settle();
    expect(server.huddles.participants(room.id)).toEqual([member.user.id]);

    expect(
      (
        await request(
          `/api/channels/${room.id}/members/${member.user.id}`,
          owner.token,
          undefined,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect(server.huddles.participants(room.id)).toEqual([]);
    caller.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: room.id, requestId: "revoked" }),
    );
    await caller.settle();
    expect(caller.participants()).toHaveLength(1);
    expect(caller.frames).toContainEqual({
      type: "ephemeral",
      event: {
        type: "huddle.join.result",
        channelId: room.id,
        requestId: "revoked",
        accepted: false,
        message: "You no longer have access to this conversation.",
      },
    });

    // A different exhausted account drops its admitted seat on disconnect.
    const ownerSocket = await connect(owner.token);
    ownerSocket.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: room.id, requestId: "join-5" }),
    );
    await ownerSocket.settle();
    expect(server.huddles.participants(room.id)).toEqual([owner.user.id]);
    moveableClock();
    ownerSocket.ws.terminate();
    await expect
      .poll(async () => {
        await passGrace();
        return server.huddles.participants(room.id);
      })
      .toEqual([]);
  });
});
