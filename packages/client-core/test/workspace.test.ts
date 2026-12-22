import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import { Api, WorkspaceClient, isUnread, normalizeServerUrl, ApiError } from "../src/index.js";
import type { WorkspaceState } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { spyOnEndpoint } from "./endpointSpy.js";

let server: WorkspaceServer;
let base: string;
let dataDir: string;
let aliceToken: string;
let bobToken: string;
let bobId: string;

/** Resolves once the store satisfies `predicate`, or rejects on timeout. */
function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
  timeoutMs = 5000,
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, timeoutMs);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-client-"));
  server = await createWorkspaceServer({
    dataDir,
    port: 0,
    workspaceName: "Sync Test",
    mdns: false,
    // These build long channels by posting hundreds of messages in a loop,
    // which is exactly the flooding the limits exist to refuse. What is under
    // test here is the client's paging, not the server's rationing.
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;

  const api = new Api(base);
  aliceToken = (
    await api.call(endpoints.register, {
      body: { handle: "alice", displayName: "Alice", password: "password123" },
    })
  ).token;
  const bob = await api.call(endpoints.register, {
    body: { handle: "bob", displayName: "Bob", password: "password123" },
  });
  bobToken = bob.token;
  bobId = bob.user.id;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("WorkspaceClient", () => {
  it("normalizes whatever address the user typed", () => {
    expect(normalizeServerUrl("192.168.1.4:8543")).toBe("http://192.168.1.4:8543");
    expect(normalizeServerUrl("192.168.1.4")).toBe("http://192.168.1.4:8543");
    expect(normalizeServerUrl("  chat.example.dev  ")).toBe("http://chat.example.dev:8543");
    expect(normalizeServerUrl("https://chat.example.dev")).toBe("https://chat.example.dev");
  });

  it("reads an IPv6 address with or without brackets", () => {
    // Discovery used to hand over "2001:db8::1:8543", which no URL can read.
    expect(normalizeServerUrl("[2001:db8::1]:8543")).toBe("http://[2001:db8::1]:8543");
    expect(normalizeServerUrl("[2001:db8::1]:9000")).toBe("http://[2001:db8::1]:9000");
    // Without brackets there can be no port: every group belongs to the address.
    expect(normalizeServerUrl("2001:db8::1")).toBe("http://[2001:db8::1]:8543");
    expect(normalizeServerUrl("::1")).toBe("http://[::1]:8543");
    expect(normalizeServerUrl("http://[2001:db8::1]:8543")).toBe("http://[2001:db8::1]:8543");
  });

  it("builds a local replica from the ready snapshot", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    const state = await until(client, (s) => s.status === "online", "connection");

    expect(state.workspaceName).toBe("Sync Test");
    expect(state.self?.handle).toBe("alice");
    expect(
      Object.values(state.users)
        .map((u) => u.handle)
        .sort(),
    ).toEqual(["alice", "bob"]);
    expect(Object.values(state.channels).some((c) => c.name === "general")).toBe(true);
    client.destroy();
  });

  it("shows a sent message immediately and reconciles it with the server's copy", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    await client.history.loadTimeline(general.id);

    client.send(general.id, "optimistic hello");
    // Visible as pending before any round trip.
    expect(client.state.pending).toHaveLength(1);
    expect(client.state.pending[0]!.text).toBe("optimistic hello");

    // The server event replaces it; no duplicate is left behind.
    await until(
      client,
      (s) =>
        s.pending.length === 0 &&
        (timelineMessages(s, general.id) ?? []).filter((m) => m.text === "optimistic hello")
          .length === 1,
      "reconciliation",
    );
    client.destroy();
  });

  it("replays what it missed while disconnected", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    await client.history.loadTimeline(general.id);
    const seqBefore = client.state.lastSeq;

    // Bob posts while this client is offline.
    client.destroy();
    await new Api(base, bobToken).call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "you missed this" },
    });

    const reconnected = new WorkspaceClient(base, aliceToken);
    // Resume from the earlier seq, the way a returning client would.
    reconnected.store.setState({ lastSeq: seqBefore });
    reconnected.connect();
    await until(reconnected, (s) => s.status === "online");
    await reconnected.history.loadTimeline(general.id);
    await until(
      reconnected,
      (s) => (timelineMessages(s, general.id) ?? []).some((m) => m.text === "you missed this"),
      "replayed message",
    );
    reconnected.destroy();
  });

  it("says which incoming messages it caught up on, and which arrived live", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    const seqBefore = client.state.lastSeq;
    client.destroy();
    const bob = new Api(base, bobToken);
    await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "sent while you were away" },
    });

    const reconnected = new WorkspaceClient(base, aliceToken);
    const heard: [string, boolean][] = [];
    reconnected.on("message", (message, { live }) => heard.push([message.text, live]));
    reconnected.store.setState({ lastSeq: seqBefore });
    reconnected.connect();
    await until(reconnected, (s) => s.status === "online");
    await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "sent while you are here" },
    });
    await until(reconnected, () => heard.length === 2, "the live message");
    // Notifications and the screen reader's new-message log both rely on this.
    expect(heard).toEqual([
      ["sent while you were away", false],
      ["sent while you are here", true],
    ]);
    reconnected.destroy();
  });

  it("keeps a message, and the connection, when telling about it fails", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    // Android's Chrome throws from a page's `new Notification`.
    client.on("message", () => {
      throw new TypeError("Failed to construct 'Notification': Illegal constructor.");
    });
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => failed.mockRestore());
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    await client.history.loadTimeline(general.id);
    const statuses: string[] = [];
    const unsubscribe = client.store.subscribe((s) => {
      if (statuses.at(-1) !== s.status) statuses.push(s.status);
    });
    onTestFinished(unsubscribe);

    await new Api(base, bobToken).call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "told or not" },
    });
    await until(
      client,
      (s) => (timelineMessages(s, general.id) ?? []).some((m) => m.text === "told or not"),
      "the message",
    );
    // It arrived as it was sent, not after the socket was dropped and reopened.
    expect(statuses.filter((status) => status !== "online")).toEqual([]);
    expect(failed).toHaveBeenCalled();
    client.destroy();
  });

  it("applies reactions, pins and saves from events", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    await client.history.loadTimeline(general.id);

    const { message } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "mark me up" },
    });
    await until(
      client,
      (s) => (timelineMessages(s, general.id) ?? []).some((m) => m.id === message.id),
      "message arrival",
    );

    const find = (s: WorkspaceState) =>
      (timelineMessages(s, general.id) ?? []).find((m) => m.id === message.id);

    // Bob reacts; the reaction shows up here.
    await new Api(base, bobToken).call(endpoints.addReaction, {
      params: { id: message.id, emoji: "🎯" },
    });
    const reacted = await until(client, (s) => (find(s)?.reactions.length ?? 0) > 0, "reaction");
    expect(find(reacted)!.reactions[0]).toEqual({ emoji: "🎯", userIds: [bobId] });

    // Alice adds hers: shown at once, and still there once the server has it.
    const aliceId = client.state.self!.id;
    const reacting = client.messages.toggleReaction(find(client.state)!, "🎯");
    expect(find(client.state)!.reactions).toEqual([{ emoji: "🎯", userIds: [bobId, aliceId] }]);
    expect(await reacting).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(find(client.state)!.reactions).toEqual([{ emoji: "🎯", userIds: [bobId, aliceId] }]);

    const pinning = client.messages.togglePin(find(client.state)!);
    expect(find(client.state)!.pinned).toBe(true); // optimistic
    expect(await pinning).toBeNull();
    await until(client, (s) => find(s)!.pinned, "pin confirmed");

    expect(await client.messages.toggleSaved(message.id)).toBeNull();
    await until(client, (s) => !!s.saved[message.id], "saved");

    // Trying a save again repeats it, rather than flipping a state that has
    // since changed and undoing what the person asked for.
    expect(await client.messages.toggleSaved(message.id, true)).toBeNull();
    expect(client.state.saved[message.id]).toBe(true);

    expect(await client.messages.toggleSaved(message.id)).toBeNull();
    await until(client, (s) => !s.saved[message.id], "unsaved");
    client.destroy();
  });

  it("puts an optimistic toggle back and says so when the server refuses it", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
    await client.history.loadTimeline(general.id);

    const { message } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "refuse me" },
    });
    await until(
      client,
      (s) => (timelineMessages(s, general.id) ?? []).some((m) => m.id === message.id),
      "message arrival",
    );
    const find = () => timelineMessages(client.state, general.id).find((m) => m.id === message.id)!;
    const wasPinned = find().pinned;

    // A refusal that only reverted would leave whoever asked with no sign
    // anything happened beyond the control quietly flipping back.
    const { pinMessage, unpinMessage, saveMessage, addReaction } = endpoints;
    for (const endpoint of [pinMessage, unpinMessage, saveMessage, addReaction])
      spyOnEndpoint(client.api, endpoint).mockRejectedValue(new Error("offline"));

    expect(await client.messages.togglePin(find())).toBeInstanceOf(ApiError);
    expect(find().pinned).toBe(wasPinned);

    expect(await client.messages.toggleSaved(message.id)).toBeInstanceOf(ApiError);
    expect(client.state.saved[message.id]).toBeUndefined();

    const reacting = client.messages.toggleReaction(find(), "\u{1F3AF}");
    expect(find().reactions).toEqual([{ emoji: "\u{1F3AF}", userIds: [client.state.self!.id] }]);
    expect(await reacting).toMatchObject({ code: "network_error" });
    expect(find().reactions).toEqual([]);
    client.destroy();
  });

  it("tracks unread state against what the user has read", async () => {
    const client = new WorkspaceClient(base, aliceToken);
    client.connect();
    await until(client, (s) => s.status === "online");
    const general = Object.values(client.state.channels).find((c) => c.name === "general")!;

    await new Api(base, bobToken).call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "unread ping" },
    });
    await until(client, (s) => isUnread(s, general.id), "unread flag");

    client.readMarks.markRead(general.id);
    expect(isUnread(client.state, general.id)).toBe(false);
    client.destroy();
  });

  it("keeps a message that arrives while the first page is on its way", async () => {
    const api = new Api(base, aliceToken);
    const { channel } = await api.call(endpoints.createChannel, {
      body: { type: "public", name: "first-page-race" },
    });
    await api.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "before anyone looked" },
    });
    const bob = new Api(base, bobToken);
    await bob.call(endpoints.joinChannel, { params: { id: channel.id } });

    const client = new WorkspaceClient(base, aliceToken);
    onTestFinished(() => client.destroy());
    client.connect();
    await until(client, (s) => s.status === "online");

    // The server reads the page, then a message is posted and arrives live,
    // and only then does the page reach the client.
    const read = client.api.listMessages.bind(client.api);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    client.api.listMessages = async (...args) => {
      const page = await read(...args);
      await released;
      return page;
    };
    const loading = client.history.loadTimeline(channel.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { message: late } = await bob.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "posted meanwhile" },
    });
    const { message: gone } = await bob.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "deleted meanwhile" },
    });
    const { message: edited } = await bob.call(endpoints.sendMessage, {
      params: { id: channel.id },
      body: { text: "first draft" },
    });
    await bob.call(endpoints.editMessage, {
      params: { id: edited.id },
      body: { text: "edited meanwhile", expectedText: edited.text },
    });
    await bob.call(endpoints.deleteMessage, { params: { id: gone.id } });
    await until(
      client,
      (s) => (s.channelLastSeq[channel.id] ?? 0) >= edited.seq,
      "the live messages",
    );
    // The edit and the deletion follow on the same socket, in order.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(client.state.timelines[channel.id]?.loaded).not.toBe(true);
    release();
    await loading;

    const texts = timelineMessages(client.state, channel.id).map((m) => m.text);
    expect(texts).toEqual(["before anyone looked", "posted meanwhile", "edited meanwhile"]);
    expect(texts).not.toContain("deleted meanwhile");
    expect(timelineMessages(client.state, channel.id).map((m) => m.id)).toContain(late.id);
  });

  it("keeps a bounded window of messages while scrolling a long channel", async () => {
    // A channel far longer than the window, so paging has to drop the far end.
    const api = new Api(base, aliceToken);
    const { channel } = await api.call(endpoints.createChannel, {
      body: { type: "public", name: "scrollback" },
    });
    for (let i = 0; i < 400; i++) {
      await api.call(endpoints.sendMessage, {
        params: { id: channel.id },
        body: { text: `history ${i}` },
      });
    }

    const client = new WorkspaceClient(base, aliceToken);
    onTestFinished(() => client.destroy());
    client.connect();
    await until(client, (s) => s.status === "online");
    const window = () => client.state.timelines[channel.id]!;

    await client.history.loadTimeline(channel.id);
    expect(window().ids).toHaveLength(50);

    // Five more pages fill the window exactly; nothing has been dropped yet.
    for (let i = 0; i < 5; i++) await client.history.loadTimeline(channel.id, { older: true });
    expect(window().ids).toHaveLength(300);
    expect(window().hasMoreNewer).toBe(false);

    // Past that, the newest end goes and is marked pageable again.
    const newestBefore = window().ids[299]!;
    await client.history.loadTimeline(channel.id, { older: true });
    expect(window().ids).toHaveLength(300);
    expect(window().hasMoreNewer).toBe(true);
    expect(window().ids[299]! < newestBefore).toBe(true);

    // Paging back down trades the other end, and stays bounded either way.
    await client.history.loadNewer(channel.id);
    expect(window().ids).toHaveLength(300);
    expect(window().hasMore).toBe(true);
  }, 60_000);
});
