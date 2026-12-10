import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Inline replies, as Discord has them beside Slack's threads: a message that
 * answers another in place, showing who wrote that one and how it began, and
 * by default notifying its author.
 */
let server: WorkspaceServer;
let base: string;
let owner: { token: string; id: string };
let peer: { token: string; id: string };
let channelId: string;
const sockets: WebSocket[] = [];

async function request(path: string, body?: unknown, method = "POST", auth = owner.token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

const send = (auth: string, body: Record<string, unknown>, channel = channelId) =>
  request(`/api/channels/${channel}/messages`, body, "POST", auth);

const post = async (auth: string, body: Record<string, unknown>, channel = channelId) => {
  const res = await send(auth, body, channel);
  expect(res.status).toBe(201);
  return res.body.message;
};

async function connect(auth: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: auth,
        lastSeq: null,
        protocolVersion: PROTOCOL_VERSION,
      }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return frames;
}

const register = async (handle: string) => {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  const created = (await res.json()) as any;
  return { token: created.token as string, id: created.user.id as string };
};

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  owner = await register("owner");
  peer = await register("peer");
  channelId = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server.stop();
});

describe("inline replies", () => {
  it("carry who wrote what they answer and how it began, and only replies carry it", async () => {
    await connect(owner.token);

    const original = await post(owner.token, { text: "Lunch at noon?" });
    expect(original).not.toHaveProperty("replyTo");
    const reply = await post(peer.token, { text: "Count me in", replyToId: original.id });
    expect(reply.replyTo).toEqual({
      id: original.id,
      userId: owner.id,
      text: "Lunch at noon?",
      fileCount: 0,
      deleted: false,
      ping: true,
    });

    const history = await request(`/api/channels/${channelId}/messages`, undefined, "GET");
    const listed = history.body.messages.find((m: { id: string }) => m.id === reply.id);
    expect(listed.replyTo.text).toBe("Lunch at noon?");
  });

  it("notify the author of what they answer as a mention would, unless asked not to", async () => {
    const original = await post(owner.token, { text: "Who has the keys?" });
    const frames = await connect(owner.token);

    await post(peer.token, { text: "I do", replyToId: original.id });
    expect(server.store.channels.unreadMentionCounts(owner.id)).toEqual({ [channelId]: 1 });
    // The author's connected devices hear their new count at once.
    await expect
      .poll(() =>
        frames.some(
          (f) =>
            f.type === "ephemeral" &&
            f.event.type === "mentions" &&
            f.event.counts[channelId] === 1,
        ),
      )
      .toBe(true);

    const quiet = await post(peer.token, {
      text: "Also me",
      replyToId: original.id,
      replyPing: false,
    });
    expect(quiet.replyTo.ping).toBe(false);
    expect(server.store.channels.unreadMentionCounts(owner.id)).toEqual({ [channelId]: 1 });

    // Answering yourself notifies nobody.
    const own = await post(owner.token, { text: "Never mind", replyToId: original.id });
    expect(own.replyTo.ping).toBe(false);

    // The notification is the reply's, not its words', so an edit keeps it.
    const mentions = await request("/api/activity?mode=mentions", undefined, "GET");
    expect(mentions.body.messages.map((m: { text: string }) => m.text)).toEqual(["I do"]);
    const pinged = mentions.body.messages[0];
    expect(
      (
        await request(
          `/api/messages/${pinged.id}`,
          { text: "I do, at my desk", expectedText: "I do" },
          "PATCH",
          peer.token,
        )
      ).status,
    ).toBe(200);
    expect(server.store.channels.unreadMentionCounts(owner.id)).toEqual({ [channelId]: 1 });
  });

  it("answer only something in their own conversation", async () => {
    const other = (await request("/api/channels", { name: "random", type: "public" })).body.channel;
    const elsewhere = await post(owner.token, { text: "Over here" }, other.id);
    const refused = await send(peer.token, { text: "Hm", replyToId: elsewhere.id });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("bad_reply_target");

    const root = await post(owner.token, { text: "Thread start" });
    const inThread = await post(peer.token, { text: "In the thread", threadRootId: root.id });
    // A reply kept to its thread is not in the channel to be answered there...
    expect((await send(owner.token, { text: "Re", replyToId: inThread.id })).status).toBe(400);
    // ...but is in its thread, as is the thread's first message.
    const answered = await post(owner.token, {
      text: "Re",
      threadRootId: root.id,
      replyToId: inThread.id,
    });
    expect(answered.replyTo.id).toBe(inThread.id);
    expect(
      (await post(owner.token, { text: "Re root", threadRootId: root.id, replyToId: root.id }))
        .replyTo.id,
    ).toBe(root.id);

    // Another thread's reply is not this thread's to answer.
    const second = await post(owner.token, { text: "Another start" });
    expect(
      (await send(owner.token, { text: "Re", threadRootId: second.id, replyToId: inThread.id }))
        .status,
    ).toBe(400);

    // A reply sent to the channel too can be answered there.
    const shown = await post(peer.token, {
      text: "Also in the channel",
      threadRootId: root.id,
      alsoSendToChannel: true,
    });
    expect((await post(owner.token, { text: "Seen", replyToId: shown.id })).replyTo.id).toBe(
      shown.id,
    );
  });

  it("settle a retried send on the first, and refuse its key for a different answer", async () => {
    const original = await post(owner.token, { text: "First" });
    const other = await post(owner.token, { text: "Second" });
    const body = { text: "Re", nonce: "reply-retry-1", replyToId: original.id };
    const first = await post(peer.token, body);
    expect((await post(peer.token, body)).id).toBe(first.id);
    const changed = await send(peer.token, { ...body, replyToId: other.id });
    expect(changed.status).toBe(409);
  });
});
