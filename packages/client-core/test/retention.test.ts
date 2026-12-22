import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";

/**
 * A connected client when retention removes old conversation (RECHECK-09):
 * what it holds of the threads that went goes too, its mention count is the
 * server's again, and a thread it followed no longer counts as unread.
 */
const DAY = 24 * 3600_000;

let server: WorkspaceServer;
let client: WorkspaceClient;
let owner: Api;
let channelId: string;
let readerId: string;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    retentionDays: 1,
    rateLimits: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const a = await api.call(endpoints.register, {
    body: { handle: "owner", displayName: "Owner", password: "password123" },
  });
  const b = await api.call(endpoints.register, {
    body: {
      handle: "reader",
      displayName: "Reader",
      password: "password123",
    },
  });
  readerId = b.user.id;
  owner = new Api(base, a.token);
  client = new WorkspaceClient(base, b.token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
});

afterEach(async () => {
  vi.useRealTimers();
  client?.destroy();
  await server?.stop();
});

/** Two days pass for the server and the client, which share this process's clock. */
function twoDaysLater() {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(Date.now() + 2 * DAY);
}

describe("a connected client when retention removes old conversation", () => {
  it("lets go of the threads that went, and of the counts they made", async () => {
    await client.history.loadTimeline(channelId);
    const { message: old } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: {
        text: `<@${readerId}> an old question`,
      },
    });
    const { message: reply } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: {
        text: "an old answer",
        threadRootId: old.id,
        alsoSendToChannel: true,
      },
    });
    await client.history.loadThread(old.id, channelId);
    // Resolves with a refusal rather than rejecting; what shows meanwhile is checked.
    void client.readMarks.setThreadFollow(old.id, true);
    await client.messages.toggleSaved(old.id, true);
    await expect.poll(() => client.state.mentionCounts[channelId]).toBe(1);
    await expect.poll(() => client.state.threadFollows[old.id]?.following).toBe(true);
    const shown = () => timelineMessages(client.state, channelId).map((m) => m.id);
    await expect.poll(shown).toEqual(expect.arrayContaining([old.id, reply.id]));

    twoDaysLater();
    // Something newer stays.
    const { message: recent } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "said today" },
    });
    expect(server.applyRetention()).toBe(2);

    await expect.poll(shown).toEqual([recent.id]);
    expect(client.state.threads[old.id]).toBeUndefined();
    expect(client.state.threadPages[old.id]).toBeUndefined();
    expect(client.state.threadFollows[old.id]).toBeUndefined();
    expect(client.state.saved[old.id]).toBeUndefined();
    await expect.poll(() => client.state.mentionCounts).toEqual({});
    expect(client.state.removedHistory[channelId]).toBeGreaterThan(0);
  });
});
