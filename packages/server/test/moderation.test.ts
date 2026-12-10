import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Slowmode and time outs (K24): a channel's managers slow its pace, and an
 * admin takes someone's voice away for a while, leaving them able to read.
 * Every refusal is the server's, with a code and words. The clock is faked,
 * so windows end and time outs run out without waiting.
 */
let server: WorkspaceServer;
let base: string;
type Account = { token: string; id: string };
let maya: Account; // the owner
let priya: Account; // an admin
let sam: Account; // a member
let alex: Account; // a member
const sockets: WebSocket[] = [];

async function call<T = any>(path: string, token: string | null, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    data: (text.startsWith("{") ? JSON.parse(text) : text) as T,
    retryAfter: res.headers.get("retry-after"),
  };
}

async function register(handle: string): Promise<Account> {
  const made = await call<{ token: string; user: { id: string } }>(
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle, password: "password123" },
  );
  return { token: made.data.token, id: made.data.user.id };
}

async function connect(token: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return { ws, frames };
}

const post = (token: string, channelId: string, body: Record<string, unknown>) =>
  call(`/api/channels/${channelId}/messages`, token, "POST", body);
const slow = (token: string, channelId: string, slowmodeSeconds: number) =>
  call(`/api/channels/${channelId}`, token, "PATCH", { slowmodeSeconds });
const timeOut = (token: string, userId: string, body: Record<string, unknown>) =>
  call(`/api/admin/users/${userId}/timeout`, token, "PUT", body);
const general = () => server.store.channels.byName("general")!.id;
/** Moves the server's clock, and so every window and time out, on by `ms`. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  maya = await register("maya");
  priya = await register("priya");
  sam = await register("sam");
  alex = await register("alex");
  expect(
    (await call(`/api/admin/users/${priya.id}`, maya.token, "PATCH", { role: "admin" })).status,
  ).toBe(200);
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server.stop();
  vi.useRealTimers();
});

describe("slowmode", () => {
  it("is set by those who manage the channel, to one of the waits offered, and is recorded", async () => {
    expect((await slow(sam.token, general(), 30)).data.error).toBe("channel_management_required");
    expect((await slow(maya.token, general(), 7)).status).toBe(400);
    const set = await slow(maya.token, general(), 30);
    expect(set.status).toBe(200);
    expect(set.data.channel.slowmodeSeconds).toBe(30);
    // Choosing what it already is records nothing.
    await slow(maya.token, general(), 30);
    expect((await slow(maya.token, general(), 0)).data.channel.slowmodeSeconds).toBeUndefined();
    const entries = server.store.audit
      .list({ limit: 10 })
      .filter((e) => e.action === "channel.slowmode_changed");
    expect(entries.map((e) => [e.actorId, e.targetType, e.targetId, e.details])).toEqual([
      [maya.id, "channel", general(), { name: "general", from: 30, to: 0 }],
      [maya.id, "channel", general(), { name: "general", from: 0, to: 30 }],
    ]);
  });

  it("holds a second message inside the window, saying how long is left, then lets it go", async () => {
    await slow(maya.token, general(), 30);
    expect((await post(sam.token, general(), { text: "first" })).status).toBe(201);
    later(12_000);
    const refused = await post(sam.token, general(), { text: "second" });
    expect(refused).toMatchObject({
      status: 403,
      data: { error: "slowmode", message: "Slowmode is on. You can send again in 18 s." },
      retryAfter: "18",
    });
    // Someone else's window is their own.
    expect((await post(alex.token, general(), { text: "hello" })).status).toBe(201);
    later(18_000);
    expect((await post(sam.token, general(), { text: "second" })).status).toBe(201);
  });

  it("does not slow channel managers, admins or the owner, nor what is scheduled", async () => {
    await slow(maya.token, general(), 30);
    for (const account of [maya, priya]) {
      expect((await post(account.token, general(), { text: "one" })).status).toBe(201);
      expect((await post(account.token, general(), { text: "two" })).status).toBe(201);
    }
    // Sam made this channel, so he manages it.
    const own = await call("/api/channels", sam.token, "POST", { type: "public", name: "sams" });
    await slow(sam.token, own.data.channel.id, 30);
    expect((await post(sam.token, own.data.channel.id, { text: "one" })).status).toBe(201);
    expect((await post(sam.token, own.data.channel.id, { text: "two" })).status).toBe(201);
    // Scheduling is not posting now, and a deleted message still counts.
    const sent = await post(alex.token, general(), { text: "oops" });
    await call(`/api/messages/${sent.data.message.id}`, alex.token, "DELETE");
    expect((await post(alex.token, general(), { text: "again" })).data.error).toBe("slowmode");
    const scheduled = await call(`/api/channels/${general()}/scheduled`, alex.token, "POST", {
      text: "later",
      sendAt: Date.now() + 5_000,
    });
    expect(scheduled.status).toBe(201);
  });
});

describe("a time out", () => {
  it("is for owners and admins to give, and never to an owner, an admin, an app or oneself", async () => {
    expect((await timeOut(sam.token, alex.id, { seconds: 3600 })).status).toBe(403);
    expect((await timeOut(priya.token, maya.id, { seconds: 3600 })).data.error).toBe(
      "timeout_protected",
    );
    expect((await timeOut(maya.token, priya.id, { seconds: 3600 })).data).toMatchObject({
      error: "timeout_protected",
      message: "Owners, admins and apps can't be timed out.",
    });
    expect((await timeOut(priya.token, priya.id, { seconds: 3600 })).status).toBe(400);
    expect((await timeOut(priya.token, sam.id, { seconds: 60 })).status).toBe(400);
  });

  it("stops posting, reacting, scheduling and calls, but not reading or writing to admins", async () => {
    const { ws, frames } = await connect(sam.token);
    const before = (await post(maya.token, general(), { text: "Hello" })).data.message.id;
    const given = await timeOut(priya.token, sam.id, { seconds: 3600, reason: " Spamming links " });
    expect(given.status).toBe(200);
    expect(given.data.timeout).toEqual({ until: expect.any(Number), reason: "Spamming links" });
    expect(given.data.timeout.until - Date.now()).toBeGreaterThan(3599_000);
    await expect
      .poll(() =>
        frames.flatMap((f) =>
          f.type === "ephemeral" && f.event.type === "timeout" ? [f.event.timeout] : [],
        ),
      )
      .toEqual([given.data.timeout]);

    expect((await post(sam.token, general(), { text: "hi" })).data).toEqual({
      error: "timed_out",
      message: "You're timed out, so you can't send messages until it ends. You can still read.",
    });
    expect(
      (
        await call(
          `/api/messages/${before}/reactions/${encodeURIComponent("👍")}`,
          sam.token,
          "PUT",
        )
      ).data.error,
    ).toBe("timed_out");
    const scheduled = await call(`/api/channels/${general()}/scheduled`, sam.token, "POST", {
      text: "later",
      sendAt: Date.now() + 60_000,
    });
    expect(scheduled.data.error).toBe("timed_out");
    expect((await call(`/api/channels/${general()}/messages`, sam.token)).status).toBe(200);

    // A direct message with the owner or an admin still goes; with a member it does not.
    const dm = async (with_: Account) =>
      (await call("/api/channels", sam.token, "POST", { type: "dm", memberIds: [with_.id] })).data
        .channel.id as string;
    expect((await post(sam.token, await dm(maya), { text: "why?" })).status).toBe(201);
    expect((await post(sam.token, await dm(priya), { text: "sorry" })).status).toBe(201);
    expect((await post(sam.token, await dm(alex), { text: "psst" })).data).toMatchObject({
      error: "timed_out",
      message:
        "You're timed out, so you can't send messages until it ends. You can still write to owners and admins.",
    });

    ws.send(JSON.stringify({ type: "huddle.join", channelId: general(), requestId: "1" }));
    await expect
      .poll(() =>
        frames.find((f) => f.type === "ephemeral" && f.event.type === "huddle.join.result"),
      )
      .toMatchObject({
        event: {
          accepted: false,
          message: "You're timed out, so you can't start or join calls until it ends.",
        },
      });

    // Others carry on.
    const maya_ = await connect(maya.token);
    maya_.ws.send(JSON.stringify({ type: "huddle.join", channelId: general(), requestId: "2" }));
    await expect
      .poll(() =>
        maya_.frames.find((f) => f.type === "ephemeral" && f.event.type === "huddle.join.result"),
      )
      .toMatchObject({ event: { accepted: true } });
    expect(
      (
        await call(
          `/api/messages/${before}/reactions/${encodeURIComponent("👍")}`,
          maya.token,
          "PUT",
        )
      ).status,
    ).toBe(200);
  });
});
