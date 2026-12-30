import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_WORK } from "../src/localWork.js";
import { reconnectWait } from "../src/workspace.js";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { backupWorkspace, restoreWorkspace } from "@ownbase/server/backup";
import { endpoints, SEND_RETRY_WINDOW_MS } from "@ownbase/protocol";
import { Api, ApiError, OUTBOX_LIMIT, WorkspaceClient } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { pastSpies, spyOnEndpoint } from "./endpointSpy.js";

const net = network();

let server: WorkspaceServer;
let client: WorkspaceClient;
let owner: Api;
let ownerToken: string;
let channelId: string;
let memberId: string;
let memberToken: string;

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
  memberId = b.user.id;
  memberToken = b.token;
  ownerToken = a.token;
  owner = new Api(base, a.token);
  client = new WorkspaceClient(base, b.token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
  await client.history.loadTimeline(channelId);
});

afterEach(async () => {
  client?.destroy();
  await server?.stop();
  vi.restoreAllMocks();
});

/** The network goes, and stays down while the test changes the real server. */
async function disconnect() {
  net.keepDown(memberToken);
  await expect.poll(() => client.state.status).toBe("reconnecting");
}

/** The network is back, and the client tries again at once. */
async function reconnect() {
  await net.restore(memberToken);
  client.connect();
}

describe("connection recovery", () => {
  it("starts over from a whole snapshot when applying an event fails, rather than replaying it again", async () => {
    const doomed = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "to be deleted" },
      })
    ).message;
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === doomed.id))
      .toBe(true);
    // A fault in this client: applying the deletion throws, every time it is applied.
    const invalidate = vi.spyOn(client.files, "invalidateMessage").mockImplementation(() => {
      throw new Error("a fault in this client");
    });
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const snapshots = () => net.heard(memberToken).filter((frame) => frame.type === "ready");
    expect(snapshots()).toHaveLength(1);

    await owner.call(endpoints.deleteMessage, { params: { id: doomed.id } });
    await expect.poll(() => client.state.status).toBe("reconnecting");
    net.networkBack();
    await expect.poll(() => snapshots().length).toBe(2);
    expect(snapshots()[1]).toMatchObject({ replayFrom: null });
    await expect.poll(() => client.state.status).toBe("online");
    // What the snapshot brings back no longer has it; the event is not heard twice.
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === doomed.id))
      .toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(invalidate).toHaveBeenCalledOnce();
    expect(snapshots()).toHaveLength(2);
    // The server's text goes in as an argument, never into the format string.
    expect(failed).toHaveBeenCalledWith(
      "Could not apply the server's %s message.",
      "event",
      expect.any(Error),
    );
  });

  it("sends from plain HTTP origins without the secure-context randomUUID API", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
    });
    try {
      client.send(channelId, "LAN browser send");
      await expect
        .poll(() =>
          timelineMessages(client.state, channelId).some((m) => m.text === "LAN browser send"),
        )
        .toBe(true);
      expect(client.state.pending).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("starts over when the server lost what it had sent and reused its seqs", async () => {
    const root = mkdtempSync(join(tmpdir(), "ownbase-recovery-"));
    const dataDir = join(root, "data");
    const start = async (port: number) => {
      server = await createWorkspaceServer({ dataDir, host: "127.0.0.1", port, mdns: false });
    };
    client.destroy();
    await server.stop();
    try {
      await start(0);
      const { port } = server;
      const base = `http://127.0.0.1:${port}`;
      const account = await new Api(base).call(endpoints.register, {
        body: {
          handle: "owner",
          displayName: "Owner",
          password: "password123",
        },
      });
      memberToken = account.token;
      owner = new Api(base, account.token);
      client = new WorkspaceClient(base, account.token);
      client.connect();
      await expect.poll(() => client.state.status).toBe("online");
      channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
      await client.history.loadTimeline(channelId);
      const texts = () => timelineMessages(client.state, channelId).map((m) => m.text);

      const backupDir = join(root, "backup");
      await backupWorkspace({ dataDir, out: backupDir });
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "lost by the server" },
      });
      await expect.poll(texts).toContain("lost by the server");
      await disconnect();
      const heard = client.state.lastSeq;

      await server.stop();
      await restoreWorkspace({ backupDir, dataDir });
      await start(port);
      // Past what this client heard, so its seq alone no longer gives it away.
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "said since" },
      });
      while (server.store.currentSeq() <= heard)
        await owner.call(endpoints.sendMessage, {
          params: { id: channelId },
          body: { text: "and more" },
        });
      await reconnect();
      await expect.poll(() => client.state.status).toBe("online");
      await expect.poll(texts).toContain("said since");
      expect(texts()).not.toContain("lost by the server");
    } finally {
      client.destroy();
      await server.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("replays changes into already-loaded history without rolling back snapshot metadata", async () => {
    const edited = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "before edit" },
      })
    ).message;
    const deleted = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "before delete" },
      })
    ).message;
    await expect.poll(() => timelineMessages(client.state, channelId).length).toBe(2);
    await client.history.loadThread(edited.id, channelId);
    await disconnect();
    await owner.call(endpoints.editMessage, {
      params: { id: edited.id },
      body: { text: "after edit", expectedText: edited.text },
    });
    await owner.call(endpoints.deleteMessage, { params: { id: deleted.id } });
    await owner.call(endpoints.addReaction, { params: { id: edited.id, emoji: "yes" } });
    await owner.call(endpoints.pinMessage, { params: { id: edited.id } });
    const reply = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "offline reply", threadRootId: edited.id },
      })
    ).message;
    const missed = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "offline message" },
      })
    ).message;
    await owner.call(endpoints.updateChannel, {
      params: { id: channelId },
      body: { topic: "intermediate" },
    });
    await owner.call(endpoints.updateChannel, {
      params: { id: channelId },
      body: { topic: "latest" },
    });
    await reconnect();
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === missed.id))
      .toBe(true);
    const items = timelineMessages(client.state, channelId);
    expect(items.some((m) => m.id === deleted.id)).toBe(false);
    expect(items.find((m) => m.id === edited.id)).toMatchObject({
      text: "after edit",
      pinned: true,
      previews: [],
      replyCount: 1,
      reactions: [{ emoji: "yes" }],
    });
    expect(client.state.threads[edited.id]).toEqual([reply.id]);
    expect(client.state.channels[channelId]?.topic).toBe("latest");
    expect(client.state.lastSeq).toBe(server.store.currentSeq());
  });

  it("tells listeners about a replay once, when it is synced, while its state changes at once (O18)", async () => {
    await disconnect();
    const missed: string[] = [];
    for (let i = 0; i < 5; i++)
      missed.push(
        (
          await owner.call(endpoints.sendMessage, {
            params: { id: channelId },
            body: { text: `missed ${i}` },
          })
        ).message.id,
      );
    const synced = net.hold(memberToken, (frame) => frame.type === "synced");
    // How many of the missed messages each telling carried.
    const told: number[] = [];
    client.store.subscribe((state) => {
      const ids = new Set(timelineMessages(state, channelId).map((m) => m.id));
      told.push(missed.filter((id) => ids.has(id)).length);
    });
    await reconnect();
    await expect.poll(() => synced.held()).toBe(1);
    const ids = timelineMessages(client.state, channelId).map((m) => m.id);
    expect(missed.every((id) => ids.includes(id))).toBe(true);
    expect(told.filter((n) => n > 0)).toEqual([]);
    synced.release();
    expect(client.state.status).toBe("online");
    expect(told.filter((n) => n > 0)).toEqual([missed.length]);
  });

  it("reloads history after replay expiry, keeping drafts and sending what was lost", async () => {
    client.setDraft(channelId, "Keep my draft");
    spyOnEndpoint(client.api, endpoints.sendMessage).mockRejectedValueOnce(new Error("offline"));
    client.send(channelId, "Keep my pending message");
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);
    const nonce = client.state.pending[0]!.nonce;
    await disconnect();
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "pruned event" },
    });
    const newest = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "after pruning" },
      })
    ).message;
    server.store.pruneEvents(1);
    await reconnect();
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === newest.id))
      .toBe(true);
    expect(client.state.drafts[channelId]).toBe("Keep my draft");
    // Lost on the way, not refused: it goes again once the workspace is back.
    await expect.poll(() => client.state.pending.length).toBe(0);
    const sent = (await owner.listMessages(channelId)).messages.filter(
      (m) => m.text === "Keep my pending message",
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.nonce).toBe(nonce);
  });

  it("says so when history reloaded after replay expiry fails, rather than loading forever", async () => {
    await disconnect();
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "pruned event" },
    });
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "after pruning" },
    });
    server.store.pruneEvents(1);
    const listMessages = vi
      .spyOn(client.api, "listMessages")
      .mockRejectedValueOnce(new ApiError(500, "http_error"));
    await reconnect();
    await expect
      .poll(() => client.state.timelineStatus[channelId])
      .toEqual({ loading: null, error: "initial" });
    expect(client.state.timelines[channelId]).toBeUndefined();
    listMessages.mockRestore();
    await client.history.loadTimeline(channelId);
    expect(client.state.timelineStatus[channelId]).toBeUndefined();
    expect(timelineMessages(client.state, channelId).at(-1)?.text).toBe("after pruning");
  });

  it("settles HTTP success even when the socket is disconnected", async () => {
    await disconnect();
    client.send(channelId, "HTTP acknowledgement");
    await expect.poll(() => client.state.pending.length).toBe(0);
    expect(
      timelineMessages(client.state, channelId).filter((m) => m.text === "HTTP acknowledgement"),
    ).toHaveLength(1);
    await reconnect();
    await expect.poll(() => client.state.status).toBe("online");
    expect(
      timelineMessages(client.state, channelId).filter((m) => m.text === "HTTP acknowledgement"),
    ).toHaveLength(1);
  });

  it("retries a lost acknowledgement with the same nonce and only one persisted message", async () => {
    await disconnect();
    const send = pastSpies(client.api, endpoints.sendMessage);
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementationOnce(async (input) => {
      await send(input);
      throw new Error("response lost");
    });
    client.send(channelId, "Only once");
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);
    const nonce = client.state.pending[0]!.nonce;
    client.retrySend(nonce);
    client.retrySend(nonce);
    await expect.poll(() => client.state.pending.length).toBe(0);
    const copies = (await owner.listMessages(channelId)).messages.filter(
      (m) => m.text === "Only once",
    );
    expect(copies).toHaveLength(1);
    expect(copies[0]?.nonce).toBe(nonce);
  });

  it("drops a revoked private channel even when its access notice could not be read (F06)", async () => {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { type: "private", name: "private-room" },
    });
    await owner.call(endpoints.inviteMember, {
      params: { id: channel.id },
      body: { userId: memberId },
    });
    await expect.poll(() => client.state.channels[channel.id]?.name).toBe("private-room");
    await owner.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "Private history" },
    });
    await client.history.loadTimeline(channel.id);
    expect(timelineMessages(client.state, channel.id)).toHaveLength(1);
    const elsewhere = new WorkspaceClient(owner.baseUrl, ownerToken);
    elsewhere.connect();
    await expect.poll(() => elsewhere.state.status).toBe("online");

    // The removal commits; the read behind the notice that tells the member fails.
    const memberships = server.store.channels.memberships.bind(server.store.channels);
    const failed = vi.spyOn(server.store.channels, "memberships").mockImplementation((userId) => {
      if (userId === memberId) throw new Error("disk");
      return memberships(userId);
    });
    await owner.call(endpoints.removeChannelMember, {
      params: { id: channel.id, userId: memberId },
    });
    await expect.poll(() => failed.mock.calls.length).toBeGreaterThan(0);
    failed.mockRestore();

    // The member's devices reconnect, which takes the client's first retry delay.
    await expect.poll(() => client.state.channels[channel.id], { timeout: 5_000 }).toBeUndefined();
    expect(client.state.memberships[channel.id]).toBeUndefined();
    expect(client.state.timelines[channel.id]).toBeUndefined();
    await expect.poll(() => client.state.status).toBe("online");
    // Nobody else was disturbed, and the owner still sees the channel.
    expect(elsewhere.state.channels[channel.id]?.name).toBe("private-room");
    expect(elsewhere.state.status).toBe("online");
    elsewhere.destroy();
  });
});

describe("outbox durability", () => {
  /** Stands in for a restart: a second client for the same account, fresh state. */
  async function restart(): Promise<WorkspaceClient> {
    const snapshot = client[LOCAL_WORK].outboxSnapshot();
    const base = client.baseUrl;
    client.destroy();
    await net.restore(memberToken);
    client = new WorkspaceClient(base, memberToken);
    client.connect();
    await expect.poll(() => client.state.status, { timeout: 5_000 }).toBe("online");
    client[LOCAL_WORK].restoreOutbox(snapshot);
    return client;
  }

  it("sends work the author committed to before a restart, exactly once", async () => {
    spyOnEndpoint(client.api, endpoints.sendMessage).mockRejectedValueOnce(
      new Error("network is down"),
    );
    client.send(channelId, "survives a restart");
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);
    const nonce = client.state.pending[0]!.nonce;

    await restart();
    await expect.poll(() => client.state.pending).toHaveLength(0);
    const { messages } = await owner.listMessages(channelId, { limit: 50 });
    expect(messages.filter((m) => m.text === "survives a restart")).toHaveLength(1);
    expect(messages.find((m) => m.text === "survives a restart")!.nonce).toBe(nonce);
  });

  it("does not turn a send the server already accepted into a second message", async () => {
    // With the socket down the client cannot learn from the broadcast either,
    // so the restart is its only route back to the truth.
    await disconnect();
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementationOnce(
      async ({ params: { id: channel }, body }) => {
        await new Api(client.baseUrl, memberToken).call(endpoints.sendMessage, {
          params: { id: channel },
          body,
        });
        throw new Error("the acknowledgement was lost");
      },
    );
    client.send(channelId, "acknowledged but unheard");
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);

    await restart();
    await expect.poll(() => client.state.pending).toHaveLength(0);
    const { messages } = await owner.listMessages(channelId, { limit: 50 });
    expect(messages.filter((m) => m.text === "acknowledged but unheard")).toHaveLength(1);
  });

  it("stops rather than posting words without the files that belonged to them", async () => {
    vi.spyOn(client.api, "uploadFile").mockRejectedValueOnce(new Error("upload interrupted"));
    client.send(channelId, "see the attached", {
      files: [new File(["contents"], "report.txt", { type: "text/plain" })],
    });
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);

    await restart();
    const restored = client.state.pending[0]!;
    expect(restored.failed).toBe(true);
    expect(restored.failureReason).toMatch(/attach them again/i);
    expect(restored.attachments.map((a) => a.name)).toEqual(["report.txt"]);
    const { messages } = await owner.listMessages(channelId, { limit: 50 });
    expect(messages.some((m) => m.text === "see the attached")).toBe(false);

    // Retrying without re-attaching keeps saying so instead of half-sending.
    client.retrySend(restored.nonce);
    await expect.poll(() => client.state.pending[0]?.failed).toBe(true);
    expect((await owner.listMessages(channelId, { limit: 50 })).messages).toHaveLength(0);
  });

  it("keeps every send it took, and refuses the one past the limit before taking it", async () => {
    await disconnect();
    spyOnEndpoint(client.api, endpoints.sendMessage).mockRejectedValue(
      new Error("network is down"),
    );
    for (let i = 1; i <= OUTBOX_LIMIT; i++)
      expect(client.send(channelId, `queued ${i}`).kind).toBe("queued");
    await expect.poll(() => client.state.pending.every((p) => p.failed)).toBe(true);

    // The composer keeps this one: nothing was taken, so nothing can be lost.
    expect(client.send(channelId, "one too many")).toEqual({
      kind: "refused",
      reason: "outbox_full",
    });
    expect(client.state.pending).toHaveLength(OUTBOX_LIMIT);
    expect(client[LOCAL_WORK].outboxSnapshot().map((e) => e.text)).toEqual(
      Array.from({ length: OUTBOX_LIMIT }, (_, i) => `queued ${i + 1}`),
    );

    await restart();
    // Fifty sends go again one after another: on a busy machine that takes
    // longer than the default second.
    await expect.poll(() => client.state.pending, { timeout: 10_000 }).toHaveLength(0);
    const { messages } = await owner.listMessages(channelId, { limit: 100 });
    expect(messages.filter((m) => m.text.startsWith("queued "))).toHaveLength(OUTBOX_LIMIT);
    expect(messages.some((m) => m.text === "one too many")).toBe(false);
  });

  it("leaves a send older than the retry window for its author, and sends it when they retry", async () => {
    const self = client.state.self!.id;
    const now = Date.now();
    const entry = (nonce: string, text: string, age: number) => ({
      nonce,
      channelId,
      threadRootId: null,
      text,
      userId: self,
      createdAt: now - age,
      attachments: [],
    });
    const send = spyOnEndpoint(client.api, endpoints.sendMessage);
    client[LOCAL_WORK].restoreOutbox([
      entry("stale-1", "written long ago", SEND_RETRY_WINDOW_MS + 60_000),
      entry("fresh-1", "written just inside the window", SEND_RETRY_WINDOW_MS - 60_000),
    ]);
    // The one inside the window goes on its own, as any restored send does.
    await expect.poll(() => client.state.pending.map((p) => p.nonce)).toEqual(["stale-1"]);
    expect(send.mock.calls.map(([{ body }]) => body.nonce)).toEqual(["fresh-1"]);
    // The other waits, and says why.
    const stale = client.state.pending[0]!;
    expect(stale).toMatchObject({ failed: true, refused: false });
    expect(stale.failureReason).toMatch(/more than 30 days ago.*Retry to send it anyway/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    let { messages } = await owner.listMessages(channelId, { limit: 50 });
    expect(messages.some((m) => m.text === "written long ago")).toBe(false);

    // The author's own Retry sends it.
    client.retrySend("stale-1");
    await expect.poll(() => client.state.pending).toHaveLength(0);
    ({ messages } = await owner.listMessages(channelId, { limit: 50 }));
    expect(messages.filter((m) => m.text === "written long ago")).toHaveLength(1);
  });

  it("keeps a send the server refused refused across a restart, until the author retries", async () => {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { type: "public", name: "plans" },
    });
    await client.api.call(endpoints.joinChannel, { params: { id: channel.id } });
    await expect.poll(() => client.state.channels[channel.id]?.id).toBe(channel.id);
    await owner.call(endpoints.updateChannel, {
      params: { id: channel.id },
      body: { archived: true },
    });
    client.send(channel.id, "sent while archived");
    await expect
      .poll(() => client.state.pending[0]?.failureReason)
      .toBe("This conversation is archived.");
    // Reopened before the restart: sending now would be the app's choice, not theirs.
    await owner.call(endpoints.updateChannel, {
      params: { id: channel.id },
      body: { archived: false },
    });

    await restart();
    const restored = client.state.pending[0]!;
    expect(restored).toMatchObject({
      failed: true,
      failureReason: "This conversation is archived.",
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await owner.listMessages(channel.id, { limit: 50 })).messages).toHaveLength(0);

    client.retrySend(restored.nonce);
    await expect.poll(() => client.state.pending).toHaveLength(0);
    const { messages } = await owner.listMessages(channel.id, { limit: 50 });
    expect(messages.map((m) => m.text)).toEqual(["sent while archived"]);
  });

  it("keeps one account's unsent work out of another's", async () => {
    await disconnect();
    client.send(channelId, "mine");
    const mine = client[LOCAL_WORK].outboxSnapshot().map((e) => ({ ...e, userId: "someone-else" }));
    expect(mine).toHaveLength(1);
    await net.restore(memberToken);
    const fresh = new WorkspaceClient(client.baseUrl, memberToken);
    fresh.connect();
    await expect.poll(() => fresh.state.status).toBe("online");
    fresh[LOCAL_WORK].restoreOutbox(mine);
    expect(fresh.state.pending).toHaveLength(0);
    fresh.destroy();
  });
});

describe("reconnecting more than once", () => {
  it("survives a run of reconnections without losing or duplicating anything", async () => {
    const sent: string[] = [];
    for (let round = 0; round < 4; round++) {
      await disconnect();
      const text = `round ${round}`;
      await owner.call(endpoints.sendMessage, { params: { id: channelId }, body: { text } });
      sent.push(text);
      await reconnect();
      await expect.poll(() => client.state.status).toBe("online");
      await expect
        .poll(() => timelineMessages(client.state, channelId).some((m) => m.text === text))
        .toBe(true);
    }
    const texts = timelineMessages(client.state, channelId).map((m) => m.text);
    // Each message once, in the order it was sent: a replay that overlapped
    // what was already applied would show one of them twice.
    expect(texts.filter((t) => t.startsWith("round "))).toEqual(sent);
    expect(client.state.lastSeq).toBe(server.store.currentSeq());
  });
});

describe("the wait before connecting again", () => {
  it("is anywhere from a moment to the backoff, so clients do not all come back at once", () => {
    // Full jitter: what one client waits says nothing about the next.
    expect(reconnectWait(1000, () => 0)).toBe(250);
    expect(reconnectWait(1000, () => 0.5)).toBe(625);
    expect(reconnectWait(1000, () => 0.9999)).toBeLessThanOrEqual(1000);
    expect(reconnectWait(30_000, () => 0.9999)).toBeGreaterThan(29_000);
    expect(reconnectWait(30_000, () => 0.9999)).toBeLessThanOrEqual(30_000);
  });

  it("can be shorter than the backoff after a dropped connection", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const droppedAt = Date.now();
    net.drop(memberToken);
    await expect.poll(() => client.state.status).toBe("reconnecting");
    await expect.poll(() => client.state.status, { interval: 10 }).toBe("online");
    // The first backoff is a second; with no jitter it was always the full second.
    expect(Date.now() - droppedAt).toBeLessThan(900);
  });
});

describe("a server that restarts", () => {
  it("has its clients back within about a second of being up, however long it took", async () => {
    // Waits at their longest, so only the backoff decides when the next try is.
    vi.spyOn(Math, "random").mockReturnValue(0.9999);
    const dataDir = mkdtempSync(join(tmpdir(), "ownbase-restart-"));
    const start = (port: number) =>
      createWorkspaceServer({ dataDir, host: "127.0.0.1", port, mdns: false });
    let restarting = await start(0);
    const { port } = restarting;
    const base = `http://127.0.0.1:${port}`;
    const { token } = await new Api(base).call(endpoints.register, {
      body: {
        handle: "owner",
        displayName: "Owner",
        password: "password123",
      },
    });
    const member = new WorkspaceClient(base, token);
    try {
      member.connect();
      await expect.poll(() => member.state.status).toBe("online");

      await restarting.stop();
      await expect.poll(() => member.state.status).toBe("reconnecting");
      // Down past the tries a growing backoff makes at 1 and 3 seconds; its next is at 7.
      await new Promise((resolve) => setTimeout(resolve, 3500));
      restarting = await start(port);
      const upAt = Date.now();
      await expect.poll(() => member.state.status, { timeout: 8000 }).toBe("online");
      expect(Date.now() - upAt).toBeLessThan(2000);
    } finally {
      member.destroy();
      await restarting.stop();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("sequence numbers with gaps in them", () => {
  it("replays across events it is not allowed to see", async () => {
    // A private room the member is not in. Its events take sequence numbers
    // that will never be delivered here, so what arrives is not consecutive —
    // and nothing may assume it is.
    const secret = (
      await owner.call(endpoints.createChannel, { body: { type: "private", name: "secret" } })
    ).channel;
    await disconnect();
    await owner.call(endpoints.sendMessage, {
      params: { id: secret.id },
      body: { text: "not for you" },
    });
    await owner.call(endpoints.sendMessage, {
      params: { id: secret.id },
      body: { text: "nor this" },
    });
    const visible = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "after the gap" },
      })
    ).message;
    await owner.call(endpoints.sendMessage, {
      params: { id: secret.id },
      body: { text: "nor this either" },
    });

    await reconnect();
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === visible.id))
      .toBe(true);
    const items = timelineMessages(client.state, channelId);
    expect(items.some((m) => m.text.includes("not for you"))).toBe(false);
    expect(client.state.channels[secret.id]).toBeUndefined();
    // Caught up to where the server is, not to the last thing it was shown;
    // otherwise every reconnection would replay the same invisible gap again.
    expect(client.state.lastSeq).toBe(server.store.currentSeq());

    // And a second reconnection has nothing left to do.
    await disconnect();
    await reconnect();
    await expect.poll(() => client.state.status).toBe("online");
    expect(
      timelineMessages(client.state, channelId).filter((m) => m.id === visible.id),
    ).toHaveLength(1);
  });
});

describe("a server that has gone backwards", () => {
  it("starts again rather than waiting for sequence numbers that will not come", async () => {
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "before the rollback" },
    });
    await expect.poll(() => timelineMessages(client.state, channelId).length).toBe(1);
    await disconnect();

    // What a restore from backup looks like from here: the client is holding a
    // cursor past anything the server still has.
    client.store.setState({
      lastSeq: server.store.currentSeq() + 5000,
    });
    const after = (
      await owner.call(endpoints.sendMessage, {
        params: { id: channelId },
        body: { text: "after the rollback" },
      })
    ).message;

    await reconnect();
    await expect.poll(() => client.state.status).toBe("online");
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === after.id))
      .toBe(true);
    // Asking to resume from a cursor the server cannot honour has to mean
    // reloading, not sitting quietly waiting for events that will never arrive.
    expect(client.state.lastSeq).toBe(server.store.currentSeq());
  });
});

describe("a refusal that will not stop on its own", () => {
  it("gives up and says why when the account must replace its password", async () => {
    const self = client.state.self!;
    await disconnect();
    server.store.accounts.setPassword(
      self.id,
      server.store.people.authByHandle(self.handle)!.passwordHash,
      server.store.people.authByHandle(self.handle)!.salt,
      true,
    );

    await reconnect();
    await expect.poll(() => client.state.status).toBe("password_change_required");
    // Retrying cannot help, so it must not keep trying: a loop that never ends
    // and never says why is worse than stopping.
    const before = client.state.status;
    await new Promise((r) => setTimeout(r, 250));
    expect(client.state.status).toBe(before);
  });
});
