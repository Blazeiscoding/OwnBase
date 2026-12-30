import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { Message } from "@ownbase/protocol";
import { Api, WorkspaceClient } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Away so long that the server answers with a fresh snapshot instead of what
 * was missed: what was held is loaded again, and nobody is taken past
 * messages they have not seen.
 */
const net = network();

let server: WorkspaceServer;
let client: WorkspaceClient;
let owner: Api;
let member: Api;
let token: string;
let channelId: string;
/** Everything said before the absence, all of it read. */
let read: Message[];

const say = async (text: string, threadRootId?: string) =>
  (
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text, threadRootId },
    })
  ).message;

async function sayMany(count: number, what: string) {
  const messages: Message[] = [];
  for (let i = 1; i <= count; i++) messages.push(await say(`${what} ${i}`));
  return messages;
}

const texts = () => timelineMessages(client.state, channelId).map((m) => m.text);
const cursor = () => client.state.memberships[channelId];

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const account = async (handle: string) =>
    (
      await new Api(base).call(endpoints.register, {
        body: { handle, displayName: handle, password: "password123" },
      })
    ).token;
  owner = new Api(base, await account("owner"));
  token = await account("member");
  member = new Api(base, token);
  client = new WorkspaceClient(base, token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
  read = await sayMany(60, "read");
  await expect.poll(() => client.state.lastSeq).toBe(server.store.currentSeq());
  client.focusConversation(channelId);
  await client.history.loadTimeline(channelId);
  client.readMarks.readLoadedTail(channelId);
  // The server has it too, so the absence starts from a cursor both agree on.
  await expect
    .poll(
      () =>
        server.store.channels
          .memberships(client.state.self!.id)
          .find((m) => m.channelId === channelId)?.lastReadSeq,
    )
    .toBe(read.at(-1)!.seq);
});

afterEach(async () => {
  client?.destroy();
  await server?.stop();
  vi.restoreAllMocks();
});

/** Down while `meanwhile` happens; `long` also loses the events that said so. */
async function away(meanwhile: () => Promise<unknown>, long = true) {
  net.keepDown(token);
  await expect.poll(() => client.state.status).toBe("reconnecting");
  await meanwhile();
  if (long) server.store.pruneEvents(1);
  const newest = vi.spyOn(client.api, "listMessages");
  const since = spyOnEndpoint(client.api, endpoints.listMessagesSince);
  const around = spyOnEndpoint(client.api, endpoints.listMessagesAround);
  await net.restore(token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  expect(net.heard(token).findLast((frame) => frame.type === "ready")).toMatchObject({
    replayFrom: long ? null : expect.any(Number),
  });
  await expect.poll(() => client.state.timelineStatus[channelId]).toBeUndefined();
  return { newest, since, around };
}

/** Pages down to the newest, and says what was met. */
async function readOn() {
  while (client.state.timelines[channelId]!.hasMoreNewer) await client.history.loadNewer(channelId);
  return texts();
}

const missedTexts = (count: number) => Array.from({ length: count }, (_, i) => `missed ${i + 1}`);

describe("a conversation opened before a long absence, and not on screen", () => {
  beforeEach(() => client.focusConversation(null));

  it.each([20, 49])("is held again from its first unread when %i were missed", async (count) => {
    const { newest, since } = await away(() => sayMany(count, "missed"));
    expect(texts().slice(-count - 1)).toEqual(["read 60", ...missedTexts(count)]);
    expect(client.state.timelines[channelId]!.hasMoreNewer).toBe(false);
    expect(newest).toHaveBeenCalledTimes(1);
    expect(since).not.toHaveBeenCalled();
    expect(cursor()).toBe(read.at(-1)!.seq);
  });

  it.each([50, 70])(
    "opens at its first unread when %i were missed, asked for only on opening",
    async (count) => {
      const { newest, since } = await away(() => sayMany(count, "missed"));
      expect(client.state.timelines[channelId]).toBeUndefined();
      expect(newest).toHaveBeenCalledTimes(1);
      expect(since).not.toHaveBeenCalled();

      await client.history.loadTimeline(channelId, { unreadAfter: cursor() });
      expect(texts()).toEqual(expect.arrayContaining(["read 60", "missed 1"]));
      client.readMarks.readLoadedTail(channelId);
      expect(cursor()).toBe(read.at(-1)!.seq);
      expect((await readOn()).slice(-count - 1)).toEqual(["read 60", ...missedTexts(count)]);
      client.readMarks.readLoadedTail(channelId);
      expect(cursor()).toBe(client.state.channelLastSeq[channelId]);
    },
  );

  it("is held at its newest when it was all read on another device meanwhile", async () => {
    const { since } = await away(async () => {
      const seq = (await sayMany(70, "missed")).at(-1)!.seq;
      await member.call(endpoints.markRead, { params: { id: channelId }, body: { seq } });
    });
    expect(texts()).toEqual(missedTexts(70).slice(-50));
    expect(client.state.timelines[channelId]!.hasMoreNewer).toBe(false);
    expect(since).not.toHaveBeenCalled();
  });

  it("opens at its first unread when opened while it is still loading again", async () => {
    let opened: Promise<void> | undefined;
    const loading: unknown[] = [];
    const stop = client.store.subscribe((state) => {
      if (state.status !== "online") return;
      stop();
      loading.push(state.timelineStatus[channelId]?.loading);
      opened = client.history.loadTimeline(channelId, { unreadAfter: cursor() });
    });
    await away(() => sayMany(70, "missed"));
    await opened;
    expect(loading).toEqual(["initial"]);
    expect(texts()).toEqual(expect.arrayContaining(["read 60", "missed 1"]));
  });
});

describe("the conversation on screen through a long absence", () => {
  it("goes on from its first unread, and reads nothing it has not shown", async () => {
    const { newest, since } = await away(() => sayMany(70, "missed"));
    expect(texts()).toEqual(expect.arrayContaining(["read 60", "missed 1"]));
    client.readMarks.readLoadedTail(channelId);
    expect(cursor()).toBe(read.at(-1)!.seq);
    expect(newest).toHaveBeenCalledTimes(1);
    expect(since).toHaveBeenCalledTimes(1);
  });

  it("is opened again by its timeline, once and with the new cursor, not loaded besides", async () => {
    const seqs: (number | undefined)[] = [];
    client.history.reopen = () => seqs.push(cursor());
    let through = 0;
    const { newest } = await away(async () => {
      const missed = await sayMany(70, "missed");
      through = missed[9]!.seq;
      await member.call(endpoints.markRead, { params: { id: channelId }, body: { seq: through } });
    });
    expect(seqs).toEqual([through]);
    expect(newest).not.toHaveBeenCalled();
  });

  it("goes back to the message being read, and on to every one missed", async () => {
    client.history.reopen = () =>
      void client.history.loadTimeline(channelId, { around: read[20]!.id, unreadAfter: cursor() });
    const { newest, since, around } = await away(() => sayMany(70, "missed"));
    expect(texts()).toEqual(expect.arrayContaining(["read 11", "read 21", "read 31"]));
    expect(texts()).not.toContain("missed 70");
    expect([newest, around, since].map((spy) => spy.mock.calls.length)).toEqual([1, 1, 0]);
    expect((await readOn()).slice(-71)).toEqual(["read 60", ...missedTexts(70)]);
  });

  it("goes to the first unread when the message being read was deleted meanwhile", async () => {
    client.history.reopen = () =>
      void client.history.loadTimeline(channelId, { around: read[20]!.id, unreadAfter: cursor() });
    await away(async () => {
      await owner.call(endpoints.deleteMessage, { params: { id: read[20]!.id } });
      await sayMany(70, "missed");
    });
    expect(texts()).toEqual(expect.arrayContaining(["read 60", "missed 1"]));
  });

  it("goes to the first unread, not to an old thread, from a reply also sent to the channel", async () => {
    const reply = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "also sent", threadRootId: read[0]!.id, alsoSendToChannel: true },
      })
    ).message;
    await expect.poll(texts).toContain("also sent");
    client.readMarks.readLoadedTail(channelId);
    client.history.reopen = () =>
      void client.history.loadTimeline(channelId, { around: reply.id, unreadAfter: cursor() });
    await away(() => sayMany(70, "missed"));
    expect(texts()).toEqual(expect.arrayContaining(["also sent", "missed 1"]));
  });

  it("brings the thread open beside it up to date", async () => {
    const root = read[59]!;
    await client.history.loadThread(root.id, channelId);
    client.focusThread(root.id);
    await away(async () => {
      await sayMany(70, "missed");
      await say("a reply meanwhile", root.id);
    });
    await expect
      .poll(() => client.state.threads[root.id]?.map((id) => client.state.messages[id]?.text))
      .toEqual(["a reply meanwhile"]);
    expect(texts()).toContain("missed 1");
  });
});

it("asks for no history after a short absence, and keeps what was loaded", async () => {
  const reopen = vi.fn();
  client.history.reopen = reopen;
  const { newest, since } = await away(() => sayMany(70, "missed"), false);
  expect(texts()).toEqual([...read.slice(-50).map((m) => m.text), ...missedTexts(70)]);
  expect(newest).not.toHaveBeenCalled();
  expect(since).not.toHaveBeenCalled();
  expect(reopen).not.toHaveBeenCalled();
});
