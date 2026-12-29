import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { EventEnvelope, Message } from "@ownbase/protocol";
import { Api, ApiError, WorkspaceClient } from "../src/index.js";
import { threadReplies, threadRootMessage, timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { pastSpies, spyOnEndpoint } from "./endpointSpy.js";

const net = network();

let server: WorkspaceServer;
let client: WorkspaceClient;
let owner: Api;
let channelId: string;
let memberId: string;
let memberToken: string;
const releases: (() => void)[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** Capture the real server snapshot, then delay only its delivery to the client. */
function holdPage<Args extends unknown[], Page>(read: (...args: Args) => Promise<Page>) {
  const captured = deferred<Page>();
  const released = deferred<void>();
  const release = () => released.resolve();
  releases.push(release);
  return {
    captured: captured.promise,
    release,
    read: async (...args: Args) => {
      const page = await read(...args);
      captured.resolve(page);
      await released.promise;
      return page;
    },
  };
}

async function caughtUp() {
  const seq = server.store.currentSeq();
  await expect.poll(() => client.state.lastSeq).toBe(seq);
}

/** Hands the client an event as its server would, numbered after what it has heard. */
function deliverEvent(event: EventEnvelope["event"], seq = client.state.lastSeq + 1) {
  net.deliver({ type: "event", envelope: { seq, event } }, memberToken);
}

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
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
  memberId = b.user.id;
  memberToken = b.token;
  client = new WorkspaceClient(base, b.token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  // Once in, the client gives an account with no time zone this device's, and
  // the server tells every device. On a busy machine that news came after a
  // scenario began holding events, one more than it counted; so it is settled
  // here, saved and then received.
  await expect.poll(() => client.state.self?.timeZone).toBeTruthy();
  await caughtUp();
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  client?.destroy();
  await server?.stop();
  vi.restoreAllMocks();
});

describe("timeline snapshot reconciliation", () => {
  it.each(["initial", "latest", "around", "older", "newer"] as const)(
    "preserves concurrent creates, edits, deletes, reactions, pins and replies through %s paging",
    async (kind) => {
      const messages: Message[] = [];
      for (let i = 0; i < 60; i++)
        messages.push(
          (
            await owner.call(endpoints.sendMessage, {
              params: { id: channelId },
              body: { text: `message ${i}` },
            })
          ).message,
        );
      await caughtUp();
      const root = messages[kind === "around" || kind === "older" ? 0 : 58]!;
      const gone = messages[kind === "around" || kind === "older" ? 1 : 59]!;
      if (kind === "latest" || kind === "older") await client.history.loadTimeline(channelId);
      if (kind === "newer") {
        await client.history.jumpToMessage(channelId, messages[0]!.id);
        expect(client.state.timelines[channelId]?.hasMoreNewer).toBe(true);
      }
      const incoming = vi.fn();
      client.on("message", incoming);
      let captured: Promise<unknown>;
      let release: () => void;
      let loading: Promise<unknown>;
      if (kind === "around") {
        const hold = holdPage(pastSpies(client.api, endpoints.listMessagesAround));
        spyOnEndpoint(client.api, endpoints.listMessagesAround).mockImplementation(hold.read);
        ({ captured, release } = hold);
        loading = client.history.jumpToMessage(channelId, root.id);
      } else if (kind === "newer") {
        const hold = holdPage(pastSpies(client.api, endpoints.listMessagesAfter));
        spyOnEndpoint(client.api, endpoints.listMessagesAfter).mockImplementation(hold.read);
        ({ captured, release } = hold);
        loading = client.history.loadNewer(channelId);
      } else {
        const hold = holdPage(client.api.listMessages.bind(client.api));
        vi.spyOn(client.api, "listMessages").mockImplementation(hold.read);
        ({ captured, release } = hold);
        loading = client.history.loadTimeline(channelId, {
          latest: kind === "latest",
          older: kind === "older",
        });
      }
      await captured;
      await owner.call(endpoints.editMessage, {
        params: { id: root.id },
        body: { text: "edited while history was on its way", expectedText: root.text },
      });
      await owner.call(endpoints.deleteMessage, { params: { id: gone.id } });
      await owner.call(endpoints.addReaction, { params: { id: root.id, emoji: "yes" } });
      await owner.call(endpoints.pinMessage, { params: { id: root.id } });
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "quiet reply", threadRootId: root.id },
      });
      const live = (
        await owner.call(endpoints.sendMessage, {
          params: { id: channelId },
          body: { text: "live arrival" },
        })
      ).message;
      await caughtUp();
      release();
      await loading;

      const timeline = client.state.timelines[channelId]!;
      expect(timelineMessages(client.state, channelId).find((m) => m.id === root.id)).toMatchObject(
        {
          text: "edited while history was on its way",
          pinned: true,
          previews: [],
          replyCount: 1,
          reactions: [{ emoji: "yes", userIds: [root.userId] }],
        },
      );
      expect(timelineMessages(client.state, channelId).some((m) => m.id === gone.id)).toBe(false);
      expect(
        timelineMessages(client.state, channelId).some((m) => m.id === live.id) ||
          timeline.hasMoreNewer,
      ).toBe(true);
      expect(new Set(timelineMessages(client.state, channelId).map((m) => m.id)).size).toBe(
        timelineMessages(client.state, channelId).length,
      );
      expect(timelineMessages(client.state, channelId).map((m) => m.id)).toEqual(
        timelineMessages(client.state, channelId)
          .map((m) => m.id)
          .sort(),
      );
      expect(incoming).toHaveBeenCalledTimes(2);
      if (kind !== "around") {
        expect(timeline.hasMoreNewer).toBe(false);
        expect(timelineMessages(client.state, channelId).at(-1)?.id).toBe(live.id);
        expect(timeline.readThroughSeq).toBe(live.seq);
      }
    },
  );

  it("does not repeat events already represented by the response watermark", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    await caughtUp();
    const read = client.api.listMessages.bind(client.api);
    const beginRead = deferred<void>();
    releases.push(() => beginRead.resolve());
    vi.spyOn(client.api, "listMessages").mockImplementation(async (...args) => {
      await beginRead.promise;
      return read(...args);
    });
    const loading = client.history.loadTimeline(channelId);
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "already in the snapshot", threadRootId: root.id },
    });
    await caughtUp();
    beginRead.resolve();
    await loading;
    expect(
      timelineMessages(client.state, channelId).find((m) => m.id === root.id)?.replyCount,
    ).toBe(1);
  });

  it("preserves a pending pin choice when an older snapshot refreshes the window", async () => {
    await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } });
    await caughtUp();
    await client.history.loadTimeline(channelId);
    const history = holdPage(client.api.listMessages.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementationOnce(history.read);
    const loading = client.history.loadTimeline(channelId, { latest: true });
    await history.captured;
    const pinRelease = deferred<void>();
    releases.push(() => pinRelease.resolve());
    const pin = pastSpies(client.api, endpoints.pinMessage);
    spyOnEndpoint(client.api, endpoints.pinMessage).mockImplementation(async (input) => {
      await pinRelease.promise;
      return pin(input);
    });
    const pinning = client.messages.togglePin(timelineMessages(client.state, channelId)[0]!);
    expect(timelineMessages(client.state, channelId)[0]?.pinned).toBe(true);
    history.release();
    await loading;
    expect(timelineMessages(client.state, channelId)[0]?.pinned).toBe(true);
    pinRelease.resolve();
    expect(await pinning).toBeNull();
    await caughtUp();
    expect(timelineMessages(client.state, channelId)[0]?.pinned).toBe(true);
  });

  it("keeps older-page continuity when live arrivals trim the captured window", async () => {
    const messages: Message[] = [];
    for (let i = 0; i < 330; i++)
      messages.push(
        (
          await owner.call(endpoints.sendMessage, {
            params: { id: channelId },
            body: { text: `message ${i}` },
          })
        ).message,
      );
    await caughtUp();
    await client.history.loadTimeline(channelId);
    for (let i = 0; i < 5; i++) await client.history.loadTimeline(channelId, { older: true });
    expect(timelineMessages(client.state, channelId)).toHaveLength(300);
    const hold = holdPage(client.api.listMessages.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementationOnce(hold.read);
    const loading = client.history.loadTimeline(channelId, { older: true });
    await hold.captured;
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "trim one" },
    });
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "trim two" },
    });
    await caughtUp();
    expect(timelineMessages(client.state, channelId)[0]?.id).toBe(messages[32]?.id);
    hold.release();
    await loading;
    expect(timelineMessages(client.state, channelId).map((m) => m.id)).toEqual(
      messages.slice(0, 300).map((m) => m.id),
    );
    expect(client.state.timelines[channelId]?.hasMoreNewer).toBe(true);
  });

  it("opens a thread at its newest replies when the reply to open at is gone (IMP-02)", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    const first = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "first", threadRootId: root.id },
      })
    ).message;
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "second", threadRootId: root.id },
    });
    await owner.call(endpoints.deleteMessage, { params: { id: first.id } });
    await caughtUp();
    await client.history.loadThread(root.id, channelId, "latest", first.id);
    expect(client.state.threadPages[root.id]).toMatchObject({ loaded: true, error: null });
    expect(threadRootMessage(client.state, root.id)?.id).toBe(root.id);
    expect(threadReplies(client.state, root.id)?.map((m) => m.text)).toEqual(["second"]);
  });

  it("drops a deleted thread when a deletion frame could not go out, and takes later messages (REV-10)", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    for (const text of ["one", "two", "three"])
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text, threadRootId: root.id },
      });
    await caughtUp();
    await client.history.loadTimeline(channelId);
    await client.history.loadThread(root.id, channelId);
    expect(client.state.threads[root.id]).toHaveLength(3);
    // The second deletion cannot be fanned out; the server closes the socket.
    const publish = server.gateway.publish.bind(server.gateway);
    let calls = 0;
    vi.spyOn(server.gateway, "publish").mockImplementation((envelope, channel) => {
      if (++calls === 2) throw new Error("could not serialize");
      publish(envelope, channel);
    });
    await owner.call(endpoints.deleteMessage, { params: { id: root.id } });
    vi.mocked(server.gateway.publish).mockRestore();
    // A later message must not carry the client past the deletions it missed.
    const later = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "later" },
      })
    ).message;

    await expect.poll(() => client.state.status).toBe("reconnecting");
    net.networkBack();
    await expect.poll(() => client.state.status).toBe("online");
    await caughtUp();
    const timeline = timelineMessages(client.state, channelId).map((m) => m.id) ?? [];
    expect(timeline).not.toContain(root.id);
    expect(timeline).toContain(later.id);
    expect(client.state.threads[root.id] ?? []).toEqual([]);
  });

  it("keeps an HTTP-acknowledged reply exactly once when its socket echo follows the page", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    await client.history.loadTimeline(channelId);
    await client.history.loadThread(root.id, channelId);
    const hold = holdPage(client.api.listMessages.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementation(hold.read);
    const loading = client.history.loadTimeline(channelId, { latest: true });
    await hold.captured;
    net.keepDown(memberToken);
    await expect.poll(() => client.state.status).toBe("reconnecting");
    expect(client.send(channelId, "HTTP reply", { threadRootId: root.id }).kind).toBe("queued");
    await expect.poll(() => client.state.pending.length).toBe(0);
    hold.release();
    await loading;
    expect(
      timelineMessages(client.state, channelId).find((m) => m.id === root.id)?.replyCount,
    ).toBe(1);
    await net.restore(memberToken);
    net.networkBack();
    await expect.poll(() => client.state.status).toBe("online");
    await caughtUp();
    expect(
      timelineMessages(client.state, channelId).find((m) => m.id === root.id)?.replyCount,
    ).toBe(1);
    expect(threadRootMessage(client.state, root.id)?.replyCount).toBe(1);
    expect(client.state.threads[root.id]).toHaveLength(1);
  });

  it("accepts only the newest of overlapping jumps", async () => {
    const messages: Message[] = [];
    for (let i = 0; i < 60; i++)
      messages.push(
        (
          await owner.call(endpoints.sendMessage, {
            params: { id: channelId },
            body: { text: `message ${i}` },
          })
        ).message,
      );
    await caughtUp();
    const hold = holdPage(pastSpies(client.api, endpoints.listMessagesAround));
    spyOnEndpoint(client.api, endpoints.listMessagesAround).mockImplementationOnce(hold.read);
    const first = client.history.jumpToMessage(channelId, messages[0]!.id);
    await hold.captured;
    await client.history.jumpToMessage(channelId, messages.at(-1)!.id);
    const newestWindow = client.state.timelines[channelId];
    hold.release();
    expect(await first).toBeUndefined();
    expect(client.state.timelines[channelId]).toBe(newestWindow);
    expect(newestWindow?.ids.at(-1)).toBe(messages.at(-1)?.id);
  });

  it("keeps the current window recoverable when the event buffer overflows", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    await caughtUp();
    await client.history.loadTimeline(channelId);
    const hold = holdPage(client.api.listMessages.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementationOnce(hold.read);
    const loading = client.history.loadTimeline(channelId, { latest: true });
    await hold.captured;
    for (let i = 1; i <= 2001; i++)
      deliverEvent({ type: "message.updated", message: { ...root, text: `edit ${i}` } });
    hold.release();
    await loading;
    expect(client.state.timelineStatus[channelId]).toEqual({ loading: null, error: "latest" });
    expect(timelineMessages(client.state, channelId)[0]?.text).toBe("edit 2001");
    // Trying again asks the server afresh: nothing of the failed load answers for it.
    const asked = vi.mocked(client.api.listMessages).mock.calls.length;
    await client.history.loadTimeline(channelId, { latest: true });
    expect(vi.mocked(client.api.listMessages).mock.calls.length).toBe(asked + 1);
    expect(client.state.timelineStatus[channelId]).toBeUndefined();
    expect(client.state.timelines[channelId]).toMatchObject({ loaded: true, hasMoreNewer: false });
    // The edits above are later than anything the page says, so they stand over it.
    expect(timelineMessages(client.state, channelId)[0]?.text).toBe("edit 2001");
  });

  it("applies retention invalidation to a captured page before it can reinstall purged history", async () => {
    const root = (
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text: "root" } })
    ).message;
    await caughtUp();
    const hold = holdPage(client.api.listMessages.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementationOnce(hold.read);
    const loading = client.history.loadTimeline(channelId);
    await hold.captured;
    deliverEvent({ type: "history.removed", channelId, rootIds: [root.id] });
    hold.release();
    await loading;
    expect(timelineMessages(client.state, channelId)).toEqual([]);
  });
});

describe("reading ahead while connecting", () => {
  /** Another device of the member's, its first page asked for before its socket opens. */
  async function readingAhead(between: () => Promise<void>) {
    const device = new WorkspaceClient(client.baseUrl, memberToken);
    const read = vi.spyOn(device.api, "listMessages");
    try {
      device.history.readAhead(channelId);
      await read.mock.results[0]!.value;
      await between();
      device.connect();
      await expect.poll(() => device.state.status).toBe("online");
      await device.history.loadTimeline(channelId);
      return { texts: timelineMessages(device.state, channelId).map((m) => m.text), read };
    } finally {
      device.destroy();
    }
  }
  const say = (text: string) =>
    owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text } });

  it("opens on the page it already has when nothing happened since", async () => {
    await say("before");
    const { texts, read } = await readingAhead(async () => {});
    expect(texts.at(-1)).toBe("before");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("asks again when something happened before the snapshot, which would be in neither", async () => {
    await say("before");
    const { texts, read } = await readingAhead(async () => void (await say("in between")));
    expect(texts.slice(-2)).toEqual(["before", "in between"]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  const reply = async (root: Message, text: string) =>
    (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text, threadRootId: root.id },
      })
    ).message;

  /** Another device of the member's, not connected yet, and what it asks for. */
  async function newDevice() {
    const root = (await say("root")).message;
    const linked = await reply(root, "reply");
    const device = new WorkspaceClient(client.baseUrl, memberToken);
    const around = spyOnEndpoint(device.api, endpoints.listMessagesAround);
    const thread = vi.spyOn(device.api, "threadHistory");
    const connect = async () => {
      device.connect();
      await expect.poll(() => device.state.status).toBe("online");
    };
    return { root, linked, device, around, thread, connect };
  }

  /** A link to a reply, or a page reloaded with its thread open, while something may happen. */
  async function openingReply(kind: "link" | "reload", between: (root: Message) => Promise<void>) {
    const { root, linked, device, around, thread, connect } = await newDevice();
    try {
      if (kind === "link") await device.history.readAheadMessage(channelId, linked.id);
      else device.history.readAheadThread(channelId, root.id);
      await thread.mock.results[0]!.value;
      await between(root);
      await connect();
      const opened =
        kind === "link" ? await device.history.jumpToMessage(channelId, linked.id) : root.id;
      if (opened === root.id)
        await device.history.loadThread(
          root.id,
          channelId,
          "latest",
          kind === "link" ? linked.id : undefined,
        );
      return {
        opened,
        replies: threadReplies(device.state, root.id)?.map((m) => m.text),
        timeline: timelineMessages(device.state, channelId).map((m) => m.text),
        asked: around.mock.calls.length + thread.mock.calls.length,
      };
    } finally {
      device.destroy();
    }
  }

  it("opens a linked reply and its thread on what it already has", async () => {
    const { replies, timeline, asked } = await openingReply("link", async () => {});
    expect(replies).toEqual(["reply"]);
    expect(timeline).toEqual(["root"]);
    expect(asked).toBe(2);
  });

  it("asks again for a linked reply when something was said before the snapshot", async () => {
    const { replies, timeline, asked } = await openingReply("link", async (root) => {
      await say("later");
      await reply(root, "later reply");
    });
    expect(replies).toEqual(["reply", "later reply"]);
    expect(timeline).toEqual(["root", "later"]);
    expect(asked).toBe(4);
  });

  it("shows nothing read ahead of a thread deleted before the snapshot", async () => {
    const { opened, replies, timeline } = await openingReply("link", async (root) => {
      await owner.call(endpoints.deleteMessage, { params: { id: root.id } });
    });
    expect(opened).toBeInstanceOf(ApiError);
    expect(replies).toBeUndefined();
    expect(timeline).toEqual([]);
  });

  it("opens a reloaded page's thread on what it already has", async () => {
    const { replies, asked } = await openingReply("reload", async () => {});
    expect(replies).toEqual(["reply"]);
    expect(asked).toBe(1);
  });

  it.each(["closed", "connected"] as const)(
    "does not ask for a linked reply's thread once %s",
    async (then) => {
      const { linked, device, around, thread, connect } = await newDevice();
      const hold = holdPage(pastSpies(device.api, endpoints.listMessagesAround));
      around.mockImplementationOnce(hold.read);
      try {
        const ahead = device.history.readAheadMessage(channelId, linked.id);
        await hold.captured;
        if (then === "closed") device.destroy();
        else await connect();
        hold.release();
        await ahead;
        expect(thread).not.toHaveBeenCalled();
      } finally {
        device.destroy();
      }
    },
  );

  it.each(["another message is opened", "the connection is lost"] as const)(
    "lets go of all it read ahead when %s",
    async (then) => {
      const { root, linked, device, around, thread, connect } = await newDevice();
      const other = (await say("other")).message;
      try {
        await device.history.readAheadMessage(channelId, linked.id);
        await connect();
        if (then === "another message is opened")
          await device.history.jumpToMessage(channelId, other.id);
        else {
          net.drop(memberToken);
          await expect.poll(() => device.state.status).not.toBe("online");
        }
        expect(around.mock.calls[0]![1]!.signal!.aborted).toBe(true);
        expect(thread.mock.calls[0]![2]!.signal!.aborted).toBe(true);
        await device.history.loadThread(root.id, channelId, "latest", linked.id);
        expect(thread).toHaveBeenCalledTimes(2);
      } finally {
        device.destroy();
      }
    },
  );

  it("stops what it read ahead when the jump that took it is overtaken", async () => {
    const { root, linked, device, around, connect } = await newDevice();
    const hold = holdPage(pastSpies(device.api, endpoints.listMessagesAround));
    around.mockImplementationOnce(hold.read);
    try {
      const ahead = device.history.readAheadMessage(channelId, linked.id);
      await hold.captured;
      await connect();
      const first = device.history.jumpToMessage(channelId, linked.id);
      expect(await device.history.jumpToMessage(channelId, root.id)).toBeNull();
      expect(around.mock.calls[0]![1]!.signal!.aborted).toBe(true);
      hold.release();
      await ahead;
      expect(await first).toBeUndefined();
    } finally {
      device.destroy();
    }
  });
});

describe("opening where reading stopped (X3)", () => {
  async function said(count: number) {
    const messages: Message[] = [];
    for (let i = 0; i < count; i++)
      messages.push(
        (
          await owner.call(endpoints.sendMessage, {
            params: { id: channelId },
            body: { text: `message ${i}` },
          })
        ).message,
      );
    await caughtUp();
    return messages;
  }

  it("opens on the first unread when more were missed than one page holds", async () => {
    const messages = await said(130);
    await client.history.loadTimeline(channelId, { unreadAfter: messages[40]!.seq });
    const timeline = client.state.timelines[channelId]!;
    const ids = timelineMessages(client.state, channelId).map((m) => m.id);
    // Some of what was read above it, the first unread, and what follows.
    expect(ids).toContain(messages[39]!.id);
    expect(ids).toContain(messages[41]!.id);
    expect(ids).not.toContain(messages.at(-1)!.id);
    expect(timeline.hasMore).toBe(true);
    expect(timeline.hasMoreNewer).toBe(true);
    // Not read through to the newest: only reaching it marks the rest read.
    expect(timeline.readThroughSeq).toBeUndefined();
  });

  it("keeps what changes while the window is on its way", async () => {
    const messages = await said(120);
    const hold = holdPage(pastSpies(client.api, endpoints.listMessagesSince));
    spyOnEndpoint(client.api, endpoints.listMessagesSince).mockImplementation(hold.read);
    const loading = client.history.loadTimeline(channelId, { unreadAfter: messages[30]!.seq });
    await hold.captured;
    await owner.call(endpoints.editMessage, {
      params: { id: messages[31]!.id },
      body: { text: "edited on the way", expectedText: messages[31]!.text },
    });
    await owner.call(endpoints.deleteMessage, { params: { id: messages[32]!.id } });
    await caughtUp();
    hold.release();
    await loading;
    const items = timelineMessages(client.state, channelId);
    expect(items.find((m) => m.id === messages[31]!.id)?.text).toBe("edited on the way");
    expect(items.some((m) => m.id === messages[32]!.id)).toBe(false);
  });
});

describe("scoped history invalidation", () => {
  async function privateRoom() {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { type: "private", name: "private-room" },
    });
    await owner.call(endpoints.inviteMember, {
      params: { id: channel.id },
      body: { userId: memberId },
    });
    await expect.poll(() => !!client.state.channels[channel.id]).toBe(true);
    return channel.id;
  }

  it("cannot reinstall a revoked channel from late timeline or thread responses", async () => {
    const privateId = await privateRoom();
    const root = (
      await owner.call(endpoints.sendMessage, {
        params: { id: privateId },
        body: { text: "private root" },
      })
    ).message;
    await caughtUp();
    const timeline = holdPage(client.api.listMessages.bind(client.api));
    const thread = holdPage(client.api.threadHistory.bind(client.api));
    vi.spyOn(client.api, "listMessages").mockImplementationOnce(timeline.read);
    vi.spyOn(client.api, "threadHistory").mockImplementationOnce(thread.read);
    const loadingTimeline = client.history.loadTimeline(privateId);
    const loadingThread = client.history.loadThread(root.id, privateId);
    await Promise.all([timeline.captured, thread.captured]);
    await owner.call(endpoints.removeChannelMember, {
      params: { id: privateId, userId: memberId },
    });
    await expect.poll(() => client.state.channels[privateId]).toBeUndefined();
    timeline.release();
    thread.release();
    await Promise.all([loadingTimeline, loadingThread]);
    expect(client.state.timelines[privateId]).toBeUndefined();
    expect(client.state.threadPages[root.id]).toBeUndefined();
    expect(client.state.threads[root.id]).toBeUndefined();
  });
});

describe("paging forward (F14)", () => {
  it("shares one transfer between identical newer-page requests, and both settle", async () => {
    const messages: Message[] = [];
    for (let i = 0; i < 120; i++)
      messages.push(
        (
          await owner.call(endpoints.sendMessage, {
            params: { id: channelId },
            body: { text: `forward ${i}` },
          })
        ).message,
      );
    await caughtUp();
    await client.history.jumpToMessage(channelId, messages[0]!.id);
    expect(client.state.timelines[channelId]?.hasMoreNewer).toBe(true);
    const after = spyOnEndpoint(client.api, endpoints.listMessagesAfter);

    await Promise.all([client.history.loadNewer(channelId), client.history.loadNewer(channelId)]);
    expect(after).toHaveBeenCalledTimes(1);
    const ids = timelineMessages(client.state, channelId).map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    const order = messages.map((m) => m.id).filter((id) => ids.includes(id));
    expect(ids.filter((id) => order.includes(id))).toEqual(order);

    // A different window is a different request, and replaces it.
    await client.history.loadNewer(channelId);
    expect(after).toHaveBeenCalledTimes(2);
  });
});
