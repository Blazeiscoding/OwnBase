import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { Message, Reminder } from "@ownbase/protocol";
import { Api, WorkspaceClient } from "../src/index.js";
import { network } from "./network.js";

const net = network();
let memberToken: string;

/** Reminders (E4) as a client keeps them, against a real server. */
const DAY = 24 * 60 * 60_000;
let server: WorkspaceServer;
let client: WorkspaceClient;
let other: WorkspaceClient;
let owner: Api;
let channelId: string;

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
      handle: "member",
      displayName: "Member",
      password: "password123",
    },
  });
  owner = new Api(base, a.token);
  // One account on two devices.
  memberToken = b.token;
  client = new WorkspaceClient(base, b.token);
  other = new WorkspaceClient(base, b.token);
  client.connect();
  other.connect();
  await expect.poll(() => client.state.status).toBe("online");
  await expect.poll(() => other.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
});

afterEach(async () => {
  vi.useRealTimers();
  client?.destroy();
  other?.destroy();
  await server?.stop();
});

const say = async (text: string, threadRootId?: string) =>
  (
    await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text, threadRootId },
    })
  ).message;

describe("reminders", () => {
  it("are set, moved and cancelled, and the account's other device keeps up", async () => {
    expect(client.state.reminders).toEqual({});
    const message = await say("Order the cake");
    const at = Date.now() + 3_600_000;

    expect(await client.messages.setReminder(message.id, at)).toBeNull();
    expect(client.state.reminders?.[message.id]).toMatchObject({ remindAt: at, dueAt: null });
    await expect.poll(() => other.state.reminders?.[message.id]?.remindAt).toBe(at);

    expect(await client.messages.setReminder(message.id, at + 60_000)).toBeNull();
    await expect.poll(() => other.state.reminders?.[message.id]?.remindAt).toBe(at + 60_000);

    expect(await client.messages.cancelReminder(message.id)).toBeNull();
    expect(client.state.reminders?.[message.id]).toBeUndefined();
    await expect.poll(() => other.state.reminders?.[message.id]).toBeUndefined();
    // Already gone, as when another device finished it first.
    expect(await client.messages.cancelReminder(message.id)).toBeNull();
  });

  it("says once, on each device, that a reminder came due, with its message", async () => {
    const due: [Reminder, Message][] = [];
    const elsewhere: Reminder[] = [];
    client.on("reminderDue", (reminder, message) => due.push([reminder, message]));
    other.on("reminderDue", (reminder) => elsewhere.push(reminder));
    const message = await say("Call the venue");

    await client.messages.setReminder(message.id, Date.now() + 300);
    await expect.poll(() => due.length, { timeout: 5_000 }).toBe(1);
    expect(due[0]![1].text).toBe("Call the venue");
    expect(client.state.reminders?.[message.id]?.dueAt).toBe(due[0]![0].dueAt);
    await expect.poll(() => elsewhere.length).toBe(1);

    // Told again, as by a later echo, it is not news.
    net.deliver(
      { type: "ephemeral", event: { type: "reminder", reminder: { ...due[0]![0] }, message } },
      memberToken,
    );
    expect(due).toHaveLength(1);
    expect(elsewhere).toHaveLength(1);
  });

  it("lets go of the reminders retention took with their threads", async () => {
    const old = await say("An old question");
    const reply = await say("An old answer", old.id);
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + 2 * DAY);
    const kept = await say("Said today");
    await client.messages.setReminder(old.id, Date.now() + 3_600_000);
    await client.messages.setReminder(reply.id, Date.now() + 3_600_000);
    await client.messages.setReminder(kept.id, Date.now() + 3_600_000);

    expect(server.applyRetention()).toBe(2);

    await expect.poll(() => Object.keys(client.state.reminders ?? {})).toEqual([kept.id]);
    expect(
      (await client.api.call(endpoints.listReminders)).reminders.map((r) => r.message.id),
    ).toEqual([kept.id]);
  });
});
