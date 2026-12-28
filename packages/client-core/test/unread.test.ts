import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient, isMessageRead, unreadThreadCount } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { pastSpies, spyOnEndpoint } from "./endpointSpy.js";

const net = network();

// The client's optimistic writes show at once and resolve with the server's
// refusal rather than reject, so tests start them with `void` to look at what
// shows meanwhile.

let server: WorkspaceServer;
let client: WorkspaceClient;
let owner: Api;
let ownerToken: string;
let member: { token: string; id: string };
let channelId: string;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const a = await api.call(endpoints.register, {
    body: { handle: "owner", displayName: "Owner", password: "password123" },
  });
  const b = await api.call(endpoints.register, {
    body: {
      handle: "member",
      displayName: "Member",
      password: "password123",
    },
  });
  owner = new Api(base, a.token);
  ownerToken = a.token;
  member = { token: b.token, id: b.user.id };
  client = new WorkspaceClient(base, b.token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
  await client.history.loadTimeline(channelId);
  client.focusConversation(channelId);
});

afterEach(async () => {
  client?.destroy();
  await server?.stop();
  vi.restoreAllMocks();
});

/** Posts as the other account and waits for it to arrive on the socket. */
async function incoming(text: string, threadRootId?: string) {
  const { message } = await owner.call(endpoints.sendMessage, {
    params: { id: channelId },
    body: { text, nonce: text, threadRootId },
  });
  await expect
    .poll(() =>
      threadRootId
        ? client.state.threads[threadRootId]?.includes(message.id)
        : timelineMessages(client.state, channelId).some((m) => m.id === message.id),
    )
    .toBe(true);
  return message;
}

const lastRead = () => client.state.memberships[channelId] ?? 0;

it("tells the screens of a read once, and not again for the server's answer and echo", async () => {
  await incoming("hello");
  let told = 0;
  const stop = client.store.subscribe((now, before) => {
    if (now.memberships !== before.memberships) told++;
  });
  const heard = vi.spyOn(client.readMarks, "channelRead");
  client.readMarks.readLoadedTail(channelId);
  // The answer to the request, which only this client has.
  await expect.poll(() => heard.mock.calls.length).toBeGreaterThan(0);
  client.readMarks.ephemeral["channel.read"](
    { type: "channel.read", channelId, seq: lastRead() },
    client.state,
  );
  stop();
  expect(told).toBe(1);
});

describe("mark unread", () => {
  it("holds a conversation unread against the automatic acknowledgement behind it", async () => {
    const first = await incoming("First");
    const second = await incoming("Second");
    client.readMarks.markRead(channelId, second.seq);
    await expect.poll(lastRead).toBe(second.seq);

    client.readMarks.markUnread(channelId, second.seq);
    expect(lastRead()).toBe(second.seq - 1);

    // The timeline keeps acknowledging its visible tail; the hold ignores it.
    client.readMarks.markRead(channelId, second.seq);
    expect(lastRead()).toBe(second.seq - 1);
    await expect
      .poll(
        async () =>
          (await owner.call(endpoints.listChannels)) && client.state.memberships[channelId],
      )
      .toBe(second.seq - 1);
    expect(first.seq).toBeLessThan(second.seq);
  });

  it("lifts the hold once the conversation is left, so coming back reads it", async () => {
    const message = await incoming("Later");
    client.readMarks.markRead(channelId, message.seq);
    client.readMarks.markUnread(channelId, message.seq);
    expect(lastRead()).toBe(message.seq - 1);

    client.focusConversation(null);
    client.focusConversation(channelId);
    client.readMarks.markRead(channelId, message.seq);
    await expect.poll(lastRead).toBe(message.seq);
  });

  it("keeps the hold across a resync that discards loaded history", async () => {
    const message = await incoming("Survives resync");
    client.readMarks.markUnread(channelId, message.seq);
    await expect.poll(lastRead).toBe(message.seq - 1);

    // Away long enough that what it missed is no longer kept: it starts over from a snapshot.
    net.keepDown(member.token);
    await expect.poll(() => client.state.status).toBe("reconnecting");
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "said while away" },
    });
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "and again" },
    });
    server.store.pruneEvents(1);
    const snapshots = () => net.heard(member.token).filter((frame) => frame.type === "ready");
    const before = snapshots().length;
    await net.restore(member.token);
    net.networkBack();
    await expect.poll(() => snapshots().length).toBe(before + 1);
    expect(snapshots().at(-1)).toMatchObject({ replayFrom: null });
    await expect.poll(() => client.state.status).toBe("online");
    client.readMarks.markRead(channelId, message.seq);
    expect(lastRead()).toBe(message.seq - 1);
  });

  it("puts the cursor back when the server refuses", async () => {
    const message = await incoming("Rejected");
    client.readMarks.markRead(channelId, message.seq);
    await expect.poll(lastRead).toBe(message.seq);

    spyOnEndpoint(client.api, endpoints.markUnread).mockRejectedValue(new Error("offline"));
    client.readMarks.markUnread(channelId, message.seq);
    expect(lastRead()).toBe(message.seq - 1);
    await expect.poll(lastRead).toBe(message.seq);

    // The failed hold was released, so ordinary reading works again.
    client.readMarks.markRead(channelId, message.seq);
    expect(lastRead()).toBe(message.seq);
  });

  /** Answers each mark unread when told to, in whatever order the test chooses. */
  function heldMarks() {
    const answers: { accept: () => void; refuse: () => void }[] = [];
    spyOnEndpoint(client.api, endpoints.markUnread).mockImplementation(
      ({ body: { seq } }) =>
        new Promise((resolve, reject) => {
          answers.push({
            accept: () => resolve({ ok: true, seq }),
            refuse: () => reject(new Error("offline")),
          });
        }),
    );
    return answers;
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("keeps a second mark of the same message when the first then fails (Q10)", async () => {
    const message = await incoming("Marked twice");
    client.readMarks.markRead(channelId, message.seq);
    await expect.poll(lastRead).toBe(message.seq);

    const answers = heldMarks();
    client.readMarks.markUnread(channelId, message.seq);
    client.readMarks.markUnread(channelId, message.seq);
    answers[1]!.accept();
    await settled();
    answers[0]!.refuse();
    await settled();

    expect(lastRead()).toBe(message.seq - 1);
    // Still held unread: looking at it does not read it again.
    client.readMarks.markRead(channelId, message.seq);
    expect(lastRead()).toBe(message.seq - 1);
  });

  it("marks a thread unread without touching the channel, and counts it", async () => {
    const root = await incoming("Thread root");
    await client.history.loadThread(root.id, channelId, "latest");
    const reply = await incoming("A reply", root.id);
    client.focusThread(root.id);
    client.readMarks.markThreadRead(root.id);
    await expect.poll(() => unreadThreadCount(client.state.threadFollows)).toBe(0);

    const channelCursor = lastRead();
    client.readMarks.markThreadUnread(root.id, reply.seq);
    await expect.poll(() => unreadThreadCount(client.state.threadFollows)).toBe(1);
    expect(lastRead()).toBe(channelCursor);

    // Reading the thread again is held until the panel is left.
    client.readMarks.markThreadRead(root.id);
    expect(unreadThreadCount(client.state.threadFollows)).toBe(1);
    client.focusThread(null);
    client.focusThread(root.id);
    client.readMarks.markThreadRead(root.id);
    await expect.poll(() => unreadThreadCount(client.state.threadFollows)).toBe(0);
  });
});

describe("reading a thread", () => {
  it("moves only the thread's cursor, so an unseen channel mention stays unread", async () => {
    const root = await incoming("Plans for Friday");
    client.readMarks.markRead(channelId, root.seq);
    await expect.poll(lastRead).toBe(root.seq);
    const mention = await incoming(`can you look <@${member.id}>`);
    await client.history.loadThread(root.id, channelId, "latest");
    const reply = await incoming(`and this <@${member.id}>`, root.id);
    await expect.poll(() => client.state.mentionCounts[channelId]).toBe(2);
    // The reply lives in its thread; the channel's newest is the mention.
    expect(client.state.channelLastSeq[channelId]).toBe(mention.seq);

    client.focusThread(root.id);
    client.readMarks.markThreadRead(root.id);
    expect(client.state.threadFollows[root.id]).toMatchObject({
      following: false,
      lastReadSeq: reply.seq,
    });
    await expect.poll(() => client.state.mentionCounts[channelId]).toBe(1);
    expect(lastRead()).toBe(root.seq);
    expect(isMessageRead(reply, client.state)).toBe(true);
    expect(isMessageRead(mention, client.state)).toBe(false);
    expect(unreadThreadCount(client.state.threadFollows)).toBe(0);

    // A fresh connection agrees: nothing about the channel was acknowledged.
    const again = new WorkspaceClient(`http://127.0.0.1:${server.port}`, member.token);
    try {
      again.connect();
      await expect.poll(() => again.state.status).toBe("online");
      expect(again.state.memberships[channelId]).toBe(root.seq);
      expect(again.state.mentionCounts[channelId]).toBe(1);
      expect(again.state.channelLastSeq[channelId]).toBe(mention.seq);
      expect(again.state.threadFollows[root.id]).toMatchObject({
        following: false,
        lastReadSeq: reply.seq,
      });
    } finally {
      again.destroy();
    }
  });

  it("keeps a newer read of a thread when an older one fails after it", async () => {
    const root = await incoming("Two replies");
    await client.history.loadThread(root.id, channelId, "latest");
    const first = await incoming("First", root.id);
    const markThreadRead = spyOnEndpoint(client.api, endpoints.markThreadRead);
    let refuse = () => {};
    markThreadRead.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new Error("offline"));
        }),
    );
    client.readMarks.markThreadRead(root.id);
    expect(client.state.threadFollows[root.id]?.lastReadSeq).toBe(first.seq);

    const second = await incoming("Second", root.id);
    client.readMarks.markThreadRead(root.id);
    expect(client.state.threadFollows[root.id]?.lastReadSeq).toBe(second.seq);

    refuse();
    await expect.poll(() => markThreadRead.mock.calls.length).toBe(2);
    await markThreadRead.mock.results[1]!.value;
    expect(client.state.threadFollows[root.id]?.lastReadSeq).toBe(second.seq);
    expect(server.store.threads.follow(member.id, root.id)?.lastReadSeq).toBe(second.seq);
  });

  it("counts a reply toward the channel's badge only when it is also sent to the channel", async () => {
    const root = await incoming("Root");
    client.readMarks.markRead(channelId, root.seq);
    await client.history.loadThread(root.id, channelId, "latest");
    await incoming("Only in the thread", root.id);
    expect(client.state.channelLastSeq[channelId]).toBe(root.seq);

    const { message } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: {
        text: "For everyone",
        nonce: "copied",
        threadRootId: root.id,
        alsoSendToChannel: true,
      },
    });
    await expect.poll(() => client.state.channelLastSeq[channelId]).toBe(message.seq);
  });
});

describe("following a thread", () => {
  const followed = async (rootId: string) =>
    (await client.api.listFollowedThreads()).threads.some((thread) => thread.root.id === rootId);

  it("sends an Unfollow only once the Follow before it is answered, so the server ends unfollowed (Q09)", async () => {
    const root = await incoming("Follow, then not");
    await client.history.loadThread(root.id, channelId, "latest");
    const send = pastSpies(client.api, endpoints.setThreadFollow);
    let release = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    // The Follow is slow to reach the server; sent together, the Unfollow would get there first.
    const sent = spyOnEndpoint(client.api, endpoints.setThreadFollow).mockImplementationOnce(
      async (input) => {
        await slow;
        return send(input);
      },
    );

    void client.readMarks.setThreadFollow(root.id, true);
    void client.readMarks.setThreadFollow(root.id, false);
    expect(client.state.threadFollows[root.id]?.following).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent.mock.calls.map(([{ body }]) => body.following)).toEqual([true]);

    release();
    await expect
      .poll(() => sent.mock.calls.map(([{ body }]) => body.following))
      .toEqual([true, false]);
    await Promise.all(sent.mock.results.map((result) => result.value));
    expect(await followed(root.id)).toBe(false);
    expect(client.state.threadFollows[root.id]?.following).toBe(false);
  });

  it("sends nothing that was waiting its turn once the client is closed", async () => {
    const root = await incoming("Closed meanwhile");
    await client.history.loadThread(root.id, channelId, "latest");
    let release = () => {};
    const sent = spyOnEndpoint(client.api, endpoints.setThreadFollow).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(new Error("offline"));
        }),
    );

    void client.readMarks.setThreadFollow(root.id, true);
    void client.readMarks.setThreadFollow(root.id, false);
    client.destroy();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(sent).toHaveBeenCalledOnce();
  });
});

describe("muting a thread", () => {
  it("round-trips, shown at once here and through the server on another device", async () => {
    const root = await incoming("Noisy thread");
    await client.history.loadThread(root.id, channelId, "latest");
    await incoming("chatter", root.id);
    void client.readMarks.setThreadFollow(root.id, true);
    const other = new WorkspaceClient(client.baseUrl, member.token);
    try {
      other.connect();
      await expect.poll(() => other.state.threadFollows[root.id]?.following).toBe(true);

      void client.readMarks.setThreadMute(root.id, true);
      expect(client.state.threadFollows[root.id]).toMatchObject({ following: false, muted: true });
      await expect.poll(() => other.state.threadFollows[root.id]?.muted).toBe(true);
      expect(server.store.threads.follow(member.id, root.id)?.muted).toBe(true);

      void client.readMarks.setThreadMute(root.id, false);
      expect(client.state.threadFollows[root.id]?.muted).toBeUndefined();
      await expect.poll(() => other.state.threadFollows[root.id]?.muted).toBeUndefined();
      expect(other.state.threadFollows[root.id]?.following).toBe(false);
    } finally {
      other.destroy();
    }
  });
});

describe("the read rule every surface uses", () => {
  const reply = (seq: number, broadcast = false) => ({
    channelId: "C1",
    seq,
    threadRootId: "R1",
    broadcast,
  });
  const follow = (lastReadSeq: number) => ({
    R1: { rootId: "R1", channelId: "C1", following: true, lastReadSeq, lastSeq: 99, revision: 1 },
  });

  it("reads what the channel shows with its cursor, and replies only through their thread", () => {
    const state = { memberships: { C1: 50 }, repliesRead: { C1: 10 }, threadFollows: {} };
    expect(
      isMessageRead({ channelId: "C1", seq: 40, threadRootId: null, broadcast: false }, state),
    ).toBe(true);
    // Without a thread cursor, as far as the membership's floor.
    expect(isMessageRead(reply(10), state)).toBe(true);
    expect(isMessageRead(reply(40), state)).toBe(false);
    // A thread cursor decides for its own thread, above or below the floor.
    expect(isMessageRead(reply(40), { ...state, threadFollows: follow(45) })).toBe(true);
    expect(isMessageRead(reply(8), { ...state, threadFollows: follow(5) })).toBe(false);
    // A reply also sent to the channel is read by either cursor.
    expect(isMessageRead(reply(40, true), state)).toBe(true);
    expect(isMessageRead(reply(60, true), { ...state, threadFollows: follow(60) })).toBe(true);
  });
});

describe("agreeing with the server about replies", () => {
  it("holds a reply read in the channel unread once its thread is marked unread, on every device", async () => {
    const root = await incoming("A thread");
    await client.history.loadThread(root.id, channelId, "latest");
    const { message: reply } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: {
        text: `for everyone, <@${member.id}>`,
        nonce: "for-everyone",
        threadRootId: root.id,
        alsoSendToChannel: true,
      },
    });
    await expect.poll(() => client.state.threads[root.id]?.includes(reply.id)).toBe(true);
    client.readMarks.markRead(channelId, reply.seq, { explicit: true });
    await expect.poll(lastRead).toBe(reply.seq);
    await expect.poll(() => client.state.mentionCounts[channelId] ?? 0).toBe(0);
    expect(isMessageRead(reply, client.state)).toBe(true);

    // The same account on a second device.
    const other = new WorkspaceClient(client.baseUrl, member.token);
    other.connect();
    try {
      await expect.poll(() => other.state.status).toBe("online");
      client.readMarks.markThreadUnread(root.id, reply.seq);
      // At once here, as the server will have it.
      expect(isMessageRead(reply, client.state)).toBe(false);
      await expect.poll(() => client.state.mentionCounts[channelId]).toBe(1);
      expect(client.state.threadFollows[root.id]?.unreadHold).toBe(reply.seq);
      // The other device hears it, and agrees.
      await expect.poll(() => other.state.threadFollows[root.id]?.unreadHold).toBe(reply.seq);
      expect(isMessageRead(reply, other.state)).toBe(false);
    } finally {
      other.destroy();
    }

    // A device connecting afresh is told of the hold in its snapshot.
    const fresh = new WorkspaceClient(client.baseUrl, member.token);
    fresh.connect();
    try {
      await expect.poll(() => fresh.state.status).toBe("online");
      expect(fresh.state.threadFollows[root.id]?.unreadHold).toBe(reply.seq);
      expect(isMessageRead(reply, fresh.state)).toBe(false);
    } finally {
      fresh.destroy();
    }

    // Reading the thread reads it everywhere.
    client.focusThread(root.id);
    client.readMarks.markThreadRead(root.id, { explicit: true });
    expect(isMessageRead(reply, client.state)).toBe(true);
    await expect.poll(() => client.state.mentionCounts[channelId] ?? 0).toBe(0);
  });

  it("does not count replies written before joining a channel as this account's to read", async () => {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { type: "public", name: "earlier" },
    });
    // A public channel takes everyone in when it is made; this account leaves
    // it, to join after the replies are written.
    await client.api.call(endpoints.leaveChannel, { params: { id: channel.id } });
    const { message: root } = await owner.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "Old", nonce: "old" },
    });
    const { message: old } = await owner.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: {
        text: "<!here> old reply",
        nonce: "old-reply",
        threadRootId: root.id,
      },
    });
    await client.api.call(endpoints.joinChannel, { params: { id: channel.id } });
    await expect.poll(() => client.state.repliesRead?.[channel.id]).toBeGreaterThanOrEqual(old.seq);
    expect(isMessageRead(old, client.state)).toBe(true);

    const { message: fresh } = await owner.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: {
        text: "<!here> new reply",
        nonce: "new-reply",
        threadRootId: root.id,
      },
    });
    await expect.poll(() => client.state.mentionCounts[channel.id]).toBe(1);
    expect(isMessageRead(fresh, client.state)).toBe(false);
    // A fresh connection is told the same floor by the server.
    const again = new WorkspaceClient(`http://127.0.0.1:${server.port}`, member.token);
    try {
      again.connect();
      await expect.poll(() => again.state.status).toBe("online");
      expect(isMessageRead(old, again.state)).toBe(true);
      expect(isMessageRead(fresh, again.state)).toBe(false);
    } finally {
      again.destroy();
    }
  });
});

describe("joining a channel", () => {
  it("starts with what was already there read, as the server keeps it", async () => {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { name: "launch", type: "public" },
    });
    await expect.poll(() => channel.id in client.state.memberships).toBe(true);
    await client.api.call(endpoints.leaveChannel, { params: { id: channel.id } });
    await expect.poll(() => channel.id in client.state.memberships).toBe(false);
    const { message } = await owner.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "Before your time" },
    });
    // Joined again from Browse channels, which the socket says as member.joined alone.
    await client.api.call(endpoints.joinChannel, { params: { id: channel.id } });
    await expect.poll(() => channel.id in client.state.memberships).toBe(true);
    expect(client.state.memberships[channel.id]).toBeGreaterThanOrEqual(message.seq);
    expect(isMessageRead(message, client.state)).toBe(true);
  });

  it("knows everyone in a channel made while it watched, though told only of its own join", async () => {
    const maker = new WorkspaceClient(client.baseUrl, ownerToken);
    try {
      maker.connect();
      await expect.poll(() => maker.state.status).toBe("online");
      const channel = await maker.createChannel({ name: "launch", type: "public" });
      if (channel instanceof Error) throw channel;
      const joins = () =>
        server.store
          .eventsSince(0, member.id)!
          .filter(({ event }) => event.type === "member.joined" && event.channelId === channel.id);
      expect(joins()).toHaveLength(2);
      const everyone = [maker.state.self!.id, member.id].sort();
      for (const each of [maker, client]) {
        const own = joins().find(
          ({ event }) => "userId" in event && event.userId === each.state.self!.id,
        )!;
        await expect.poll(() => each.state.memberChanges[channel.id]).toBe(own.seq);
        expect([...((await each.channelMembers(channel.id)) as string[])].sort()).toEqual(everyone);
      }

      expect(client.state.repliesRead[channel.id]).toBe(client.state.memberships[channel.id]);

      // What comes next reaches both: a message, then someone leaving an open member list.
      const { message } = await owner.call(endpoints.sendMessage, {
        params: { id: channel.id },
        body: { text: "Welcome" },
      });
      for (const each of [maker, client])
        await expect.poll(() => each.state.channelLastSeq[channel.id]).toBe(message.seq);
      expect(isMessageRead(message, client.state)).toBe(false);
      await client.api.call(endpoints.leaveChannel, { params: { id: channel.id } });
      await expect.poll(() => maker.state.memberChanges[channel.id]).toBeGreaterThan(message.seq);
    } finally {
      maker.destroy();
    }
  });
});
