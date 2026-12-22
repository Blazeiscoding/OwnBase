import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { Message } from "@ownbase/protocol";
import {
  Api,
  WorkspaceClient,
  forwardOf,
  readStoredOutbox,
  type WorkspaceState,
} from "../src/index.js";
import { storedPending } from "../src/outbox.js";
import { quoteChanges, requote } from "../src/replies.js";
import { timelineMessages } from "../src/messageCache.js";

/**
 * Forwarding on the client (E1): a send carries the message it passes on and
 * shows it while sending, and a forward already held follows its original
 * when that is edited or deleted, though the original lives in another
 * conversation.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let aliceToken: string;
let bobToken: string;

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, 5000);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

/** Alice, online, with #general loaded and a public #news of Bob's that she can read. */
async function online() {
  const bob = new Api(base, bobToken);
  const { channel: news } = await bob.call(endpoints.createChannel, {
    body: {
      type: "public",
      name: `news-${Math.random().toString(36).slice(2, 8)}`,
    },
  });
  const client = new WorkspaceClient(base, aliceToken);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
  await client.history.loadTimeline(general.id);
  return { client, general, news, bob };
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-forward-"));
  server = await createWorkspaceServer({ dataDir, port: 0, mdns: false, rateLimits: false });
  base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  aliceToken = (
    await api.call(endpoints.register, {
      body: { handle: "alice", displayName: "Alice", password: "password123" },
    })
  ).token;
  bobToken = (
    await api.call(endpoints.register, {
      body: { handle: "bob", displayName: "Bob", password: "password123" },
    })
  ).token;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("forwarding on the client", () => {
  it("sends a forward with its comment, and shows the card while sending", async () => {
    const { client, general, news, bob } = await online();
    const { message: original } = await bob.call(endpoints.sendMessage, {
      params: { id: news.id },
      body: { text: "We ship Friday" },
    });

    client.send(general.id, "FYI", { forward: forwardOf(original, general.id, true) });
    expect(client.state.pending[0]!.forward).toMatchObject({
      id: original.id,
      text: "We ship Friday",
      hidden: false,
    });
    const sent = await until(
      client,
      (s) =>
        s.pending.length === 0 && !!timelineMessages(s, general.id).some((m) => m.text === "FYI"),
      "delivery",
    );
    const forward = timelineMessages(sent, general.id).find((m) => m.text === "FYI")!;
    expect(forward.forwardedFrom).toMatchObject({
      id: original.id,
      channelId: news.id,
      text: "We ship Friday",
    });

    // With nothing to say of its own, it still goes.
    expect(
      client.send(general.id, "", { forward: forwardOf(original, general.id, true) }).kind,
    ).toBe("queued");
    await until(client, (s) => s.pending.length === 0, "the bare forward");
  });

  it("says why a forward was refused once what it passes on is gone", async () => {
    const { client, general, news, bob } = await online();
    const { message: original } = await bob.call(endpoints.sendMessage, {
      params: { id: news.id },
      body: { text: "Soon gone" },
    });
    const { message: forward } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "",
        forwardFrom: original.id,
      },
    });
    await bob.call(endpoints.deleteMessage, { params: { id: original.id } });

    // Chosen before the deletion reached this window: the original itself,
    // and the forward of it, which now has nothing to pass on.
    client.send(general.id, "", { forward: forwardOf(original, general.id, true) });
    client.send(general.id, "", { forward: forwardOf(forward, general.id, true) });
    const failed = await until(
      client,
      (s) => s.pending.length === 2 && s.pending.every((p) => p.failed),
      "both refusals",
    );
    expect(failed.pending.map((p) => [p.refused, p.failureReason])).toEqual([
      [true, "The message this forwards is no longer there."],
      [true, "What this forwards is private or deleted, so it cannot be passed on."],
    ]);
  });
});

describe("a forward's card", () => {
  const message = (over: Partial<Message> = {}): Message => ({
    id: "O1",
    channelId: "C_SECRET",
    userId: "U_BOB",
    text: "The plan",
    threadRootId: null,
    broadcast: false,
    seq: 1,
    createdAt: 5,
    editedAt: null,
    nonce: null,
    replyCount: 0,
    reactions: [],
    files: [],
    pinned: false,
    previews: [],
    actions: [],
    ...over,
  });

  it("shows a private original only in its own conversation", () => {
    expect(forwardOf(message(), "C_GENERAL", false)).toEqual({
      id: "O1",
      channelId: "C_SECRET",
      userId: "",
      text: "",
      files: [],
      createdAt: 0,
      deleted: false,
      hidden: true,
    });
    expect(forwardOf(message(), "C_SECRET", false)).toMatchObject({
      text: "The plan",
      hidden: false,
    });
    expect(forwardOf(message(), "C_GENERAL", true)).toMatchObject({
      text: "The plan",
      hidden: false,
    });
  });

  it("follows an edit and a deletion, and a hidden one shows nothing either way", () => {
    const shown = message({ id: "F1", forwardedFrom: forwardOf(message(), "C_SECRET", false) });
    const hidden = message({ id: "F2", forwardedFrom: forwardOf(message(), "C_GENERAL", false) });
    const edited = requote(
      [shown, hidden],
      quoteChanges({ type: "message.updated", message: message({ text: "The new plan" }) })!,
    );
    expect(edited[0]!.forwardedFrom!.text).toBe("The new plan");
    expect(edited[1]).toBe(hidden);
    const deleted = requote(
      [shown, hidden],
      quoteChanges({
        type: "message.deleted",
        messageId: "O1",
        channelId: "C_SECRET",
        threadRootId: null,
      })!,
    );
    expect(deleted[0]!.forwardedFrom).toMatchObject({ deleted: true, text: "" });
    expect(deleted[1]!.forwardedFrom).toMatchObject({ deleted: true, hidden: true, text: "" });
    // A list with no forward of what changed comes back as it was.
    const list = [message({ id: "X1" })];
    expect(
      requote(
        list,
        quoteChanges({
          type: "message.deleted",
          messageId: "O1",
          channelId: "C_SECRET",
          threadRootId: null,
        })!,
      ),
    ).toBe(list);
  });

  it("keeps what a waiting send forwards across a restart, and refuses a malformed one", () => {
    const entry = {
      nonce: "n1",
      channelId: "C1",
      threadRootId: null,
      text: "",
      userId: "U1",
      createdAt: 1,
      attachments: [],
      forward: forwardOf(message(), "C_SECRET", false),
    };
    expect(storedPending(entry).forward).toEqual(entry.forward);
    expect(readStoredOutbox([entry])?.entries[0]?.forward).toEqual(entry.forward);
    expect(readStoredOutbox([{ ...entry, forward: { id: "O1" } }])).toBeNull();
  });
});
