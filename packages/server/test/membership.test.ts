import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient, APP_SCOPES } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { closeSockets, startServer } from "./harness.js";

/**
 * Losing a membership, by removal or by leaving: what each person is told,
 * who keeps a seat in the room's call, and what a group conversation becomes
 * when someone leaves it and the same people start one again.
 */
type Person = { token: string; id: string };

let server: WorkspaceServer;
let base: string;
let owner: Person;
let ana: Person;
let ben: Person;
const sockets: WebSocket[] = [];

async function request(path: string, token: string, method = "POST", body?: unknown) {
  const { status, body: data } = await harness.request(base, path, { body, method, token });
  return { status, data };
}

const register = (handle: string): Promise<Person> => harness.register(base, handle);

async function connect(person: Person) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: person.token,
        lastSeq: null,
        protocolVersion: PROTOCOL_VERSION,
      }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  const heard = (predicate: (frame: ServerToClient) => boolean) =>
    expect.poll(() => frames.some(predicate)).toBe(true);
  return { ws, frames, heard };
}

const lostAccess = (channelId: string) => (f: ServerToClient) =>
  f.type === "ephemeral" &&
  f.event.type === "channel.access" &&
  f.event.channelId === channelId &&
  f.event.channel === null &&
  f.event.membership === null;

const left = (channelId: string, userId: string) => (f: ServerToClient) =>
  f.type === "event" &&
  f.envelope.event.type === "member.left" &&
  f.envelope.event.channelId === channelId &&
  f.envelope.event.userId === userId;

const huddleOf = (channelId: string, userIds: string[]) => (f: ServerToClient) =>
  f.type === "ephemeral" &&
  f.event.type === "huddle.participants" &&
  f.event.channelId === channelId &&
  [...f.event.userIds].sort().join() === [...userIds].sort().join();

const post = (channelId: string, by: Person, text: string) =>
  request(`/api/channels/${channelId}/messages`, by.token, "POST", { text });
const history = (channelId: string, by: Person) =>
  request(`/api/channels/${channelId}/messages`, by.token, "GET");

beforeEach(async () => {
  ({ server, base } = await startServer({
    dataDir: ":memory:",
  }));
  owner = await register("owner");
  ana = await register("ana");
  ben = await register("ben");
});

afterEach(async () => {
  closeSockets(sockets);
  await server.stop();
});

describe("removing someone from a room", () => {
  it("tells them and the room, ends their seat in a private room's call, and stops what follows", async () => {
    const room = await request("/api/channels", owner.token, "POST", {
      type: "private",
      name: "leads",
      memberIds: [ana.id, ben.id],
    });
    const roomId = room.data.channel.id as string;
    const anaSocket = await connect(ana);
    const benSocket = await connect(ben);
    anaSocket.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: roomId, requestId: "join-6" }),
    );
    benSocket.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: roomId, requestId: "join-7" }),
    );
    await anaSocket.heard(huddleOf(roomId, [ana.id, ben.id]));

    expect(
      (await request(`/api/channels/${roomId}/members/${ben.id}`, owner.token, "DELETE")).status,
    ).toBe(200);

    await benSocket.heard(lostAccess(roomId));
    await anaSocket.heard(left(roomId, ben.id));
    await anaSocket.heard(huddleOf(roomId, [ana.id]));
    expect(server.huddles.participants(roomId)).toEqual([ana.id]);
    // Asking to sit back down in the call is refused.
    benSocket.ws.send(
      JSON.stringify({ type: "huddle.join", channelId: roomId, requestId: "join-8" }),
    );

    benSocket.frames.length = 0;
    await post(roomId, ana, "After Ben left");
    await anaSocket.heard(
      (f) =>
        f.type === "event" &&
        f.envelope.event.type === "message.created" &&
        f.envelope.event.message.text === "After Ben left",
    );
    expect(
      benSocket.frames.some(
        (f) => f.type === "event" && f.envelope.event.type === "message.created",
      ),
    ).toBe(false);
    expect(server.huddles.participants(roomId)).toEqual([ana.id]);
    expect((await history(roomId, ben)).status).toBe(404);
  });
});

describe("public rooms take in everyone", () => {
  const joined = (channelId: string, userId: string) => (f: ServerToClient) =>
    f.type === "event" &&
    f.envelope.event.type === "member.joined" &&
    f.envelope.event.channelId === channelId &&
    f.envelope.event.userId === userId;
  const guestJoin = async (displayName: string): Promise<Person> => {
    const res = await fetch(`${base}/api/auth/guest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName }),
    });
    const data = (await res.json()) as any;
    return { token: data.token, id: data.user.id };
  };

  it("adds everyone here when one is made, and tells them at once", async () => {
    server.setAccessPolicy("guest_allowed");
    const gone = await guestJoin("Gone");
    // Turning guests off ends every guest's session; this one never returns.
    server.setAccessPolicy("account_required");
    server.setAccessPolicy("guest_allowed");
    const visitor = await guestJoin("Visitor");
    const cleo = await register("cleo");
    await request(`/api/admin/users/${cleo.id}`, owner.token, "PATCH", { deactivated: true });
    const app = await request("/api/apps", owner.token, "POST", {
      name: "Deploys",
      scopes: APP_SCOPES,
    });
    const anaSocket = await connect(ana);

    const room = await request("/api/channels", owner.token, "POST", {
      type: "public",
      name: "lobby",
    });
    const roomId = room.data.channel.id as string;

    await anaSocket.heard(joined(roomId, ana.id));
    const members = server.store.channels.memberIds(roomId);
    expect([...members].sort()).toEqual([owner.id, ana.id, ben.id, visitor.id].sort());
    for (const outsider of [gone.id, cleo.id, app.data.botUser.id as string])
      expect(members).not.toContain(outsider);
  });

  /** Who `frames` says joined a room, in the order it was told. */
  const joinsIn = (frames: ServerToClient[], channelId: string) =>
    frames.flatMap((f) =>
      f.type === "event" &&
      f.envelope.event.type === "member.joined" &&
      f.envelope.event.channelId === channelId
        ? [f.envelope.event.userId]
        : [],
    );
  const make = async (type: "public" | "private", name: string) => {
    const memberIds = type === "private" ? [ana.id, ben.id] : undefined;
    const made = await request("/api/channels", owner.token, "POST", { type, name, memberIds });
    expect(made.status).toBe(201);
    return made.data.channel.id as string;
  };

  it("tells each person only of their own join when one is made, and everyone of a later one", async () => {
    const everyone = [owner, ana, ben];
    const devices = await Promise.all(everyone.map(connect));
    const settle = () =>
      Promise.all(
        devices.map(({ ws, frames }) => {
          const from = frames.length;
          ws.send(JSON.stringify({ type: "ping" }));
          return expect.poll(() => frames.slice(from).some((f) => f.type === "pong")).toBe(true);
        }),
      );
    const before = server.store.currentSeq();
    const roomId = await make("public", "lobby");
    await settle();
    expect(devices.map((d) => joinsIn(d.frames, roomId))).toEqual(everyone.map((p) => [p.id]));

    // Every join is still recorded, which is what apps, shared channels and replays read.
    const recorded = server.store.eventsSince(before, owner.id)!;
    expect(recorded.map((e) => e.event.type)).toEqual([
      "channel.created",
      "member.joined",
      "member.joined",
      "member.joined",
    ]);
    // Someone whose connection dropped at their own join is caught up from there.
    const own = recorded[1]!;
    const back = await harness.connect(base, owner.token, sockets, own.seq);
    await expect.poll(() => back.some((f) => f.type === "synced")).toBe(true);
    expect(back[0]).toMatchObject({ type: "ready", replayFrom: own.seq });
    expect(back.flatMap((f) => (f.type === "event" ? [f.envelope] : []))).toEqual(
      recorded.slice(2),
    );

    // Open member lists follow who comes and goes once the room is there.
    await request(`/api/channels/${roomId}/leave`, ben.token);
    await request(`/api/channels/${roomId}/join`, ben.token);
    for (const device of devices) {
      await device.heard(left(roomId, ben.id));
      await expect.poll(() => joinsIn(device.frames, roomId).at(-1)).toBe(ben.id);
    }
    expect(joinsIn(devices[1]!.frames, roomId)).toEqual([ana.id, ben.id]);

    // A private room's few founding members hear of each other as before.
    const privateId = await make("private", "leads");
    await settle();
    for (const device of devices)
      expect(joinsIn(device.frames, privateId).sort()).toEqual(everyone.map((p) => p.id).sort());
  });
});

describe("group conversations", () => {
  const startGroup = (by: Person, others: Person[]) =>
    request("/api/channels", by.token, "POST", {
      type: "group_dm",
      memberIds: others.map((o) => o.id),
    });

  it("returns the same group to anyone starting one with the same people", async () => {
    const first = await startGroup(owner, [ana, ben]);
    expect(first.status).toBe(201);
    const again = await startGroup(ben, [owner, ana]);
    expect(again.status).toBe(200);
    expect(again.data.channel.id).toBe(first.data.channel.id);
  });

  it("starts a new group when the same people start again after someone left, without the old history", async () => {
    const group = (await startGroup(owner, [ana, ben])).data.channel;
    await post(group.id, owner, "Said after Ben left");
    await request(`/api/channels/${group.id}/leave`, ben.token);
    await post(group.id, ana, "Also after Ben left");

    const restarted = await startGroup(owner, [ana, ben]);
    expect(restarted.status).toBe(201);
    expect(restarted.data.channel.id).not.toBe(group.id);
    expect(restarted.data.channel.type).toBe("group_dm");
    const seen = await history(restarted.data.channel.id, ben);
    expect(seen.status).toBe(200);
    expect(seen.data.messages).toEqual([]);
    expect((await history(group.id, ben)).status).toBe(404);
    // The ones who stayed still have the old group, and its history.
    expect(
      (await history(group.id, ana)).data.messages.map((m: { text: string }) => m.text),
    ).toEqual(expect.arrayContaining(["Said after Ben left", "Also after Ben left"]));
  });

  it("cannot be left if it is a direct message, nor have anyone added", async () => {
    const dm = (
      await request("/api/channels", owner.token, "POST", { type: "dm", memberIds: [ana.id] })
    ).data.channel;
    const leave = await request(`/api/channels/${dm.id}/leave`, ana.token);
    expect(leave.status).toBe(400);
    expect(leave.data.error).toBe("cannot_leave_dm");
    const group = (await startGroup(owner, [ana, ben])).data.channel;
    const cara = await register("cara");
    for (const conversation of [dm.id, group.id]) {
      const added = await request(
        `/api/channels/${conversation}/invite-member`,
        owner.token,
        "POST",
        { userId: cara.id },
      );
      expect(added.status).toBe(400);
      expect(added.data.error).toBe("cannot_invite_to_dm");
    }
  });
});
