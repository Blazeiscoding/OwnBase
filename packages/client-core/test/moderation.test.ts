import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, selfTimedOutIn, slowmodeUntil, WorkspaceClient } from "../src/index.js";

/**
 * Slowmode and time outs (K24) as the client holds them: until when its next
 * message waits, and whether a time out keeps it from writing here, from the
 * server's own word.
 */
let server: WorkspaceServer;
let owner: WorkspaceClient;
let member: WorkspaceClient;
let ownerId: string;
let memberId: string;
let generalId: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const a = await api.register({ handle: "maya", displayName: "Maya", password: "password123" });
  const b = await api.register({ handle: "sam", displayName: "Sam", password: "password123" });
  ownerId = a.user.id;
  memberId = b.user.id;
  owner = new WorkspaceClient(base, a.token);
  member = new WorkspaceClient(base, b.token);
  owner.connect();
  member.connect();
  await expect.poll(() => member.state.status).toBe("online");
  await expect.poll(() => owner.state.status).toBe("online");
  generalId = Object.values(member.state.channels).find((c) => c.name === "general")!.id;
});

afterEach(async () => {
  owner?.destroy();
  member?.destroy();
  await server?.stop();
  vi.useRealTimers();
});

describe("slowmode", () => {
  it("holds the next message for the window after one's own, and not a manager's", async () => {
    expect(await owner.updateChannel(generalId, { slowmodeSeconds: 30 })).toBeNull();
    await expect.poll(() => member.state.channels[generalId]?.slowmodeSeconds).toBe(30);
    expect(slowmodeUntil(member.state, generalId)).toBe(0);
    // As the open conversation's composer sees it.
    await member.loadTimeline(generalId);

    const before = Date.now();
    member.send(generalId, "first");
    // At once, while it is still sending, and still once it has gone.
    expect(slowmodeUntil(member.state, generalId)).toBeGreaterThanOrEqual(before + 30_000);
    await expect.poll(() => member.state.pending.length).toBe(0);
    const until = slowmodeUntil(member.state, generalId);
    expect(until - Date.now()).toBeGreaterThan(28_000);
    expect(until - Date.now()).toBeLessThanOrEqual(30_000);
    // A thread of the channel has a window of its own.
    const root = Object.values(member.state.messages).find((m) => m.text === "first")!;
    expect(slowmodeUntil(member.state, generalId, root.id)).toBe(0);
    expect(slowmodeUntil(member.state, generalId, root.id, true)).toBe(until);

    await owner.loadTimeline(generalId);
    owner.send(generalId, "from the owner");
    await expect.poll(() => owner.state.pending.length).toBe(0);
    expect(slowmodeUntil(owner.state, generalId)).toBe(0);

    vi.setSystemTime(until);
    expect(slowmodeUntil(member.state, generalId)).toBe(0);
  });

  it("says how long is left when the server holds a message the client did not", async () => {
    await owner.updateChannel(generalId, { slowmodeSeconds: 30 });
    await expect.poll(() => member.state.channels[generalId]?.slowmodeSeconds).toBe(30);
    member.send(generalId, "first");
    member.send(generalId, "second");
    await expect
      .poll(() => member.state.pending.find((p) => p.text === "second"))
      .toMatchObject({
        failed: true,
        refused: true,
        failureReason: expect.stringMatching(/^Slowmode is on\. You can send again in \d+ s\.$/),
      });
  });
});

describe("a time out", () => {
  it("reaches the person, keeps them from writing but to admins, and ends when ended", async () => {
    const dm = await member.openDm([ownerId]);
    if (dm instanceof Error) throw dm;
    const timeout = await owner.admin.timeOut(memberId, 3600, "Too many links");
    if (timeout instanceof Error) throw timeout;
    await expect.poll(() => member.state.timeout).toEqual(timeout);
    expect(timeout.reason).toBe("Too many links");
    expect(selfTimedOutIn(member.state, generalId)).toBe(true);
    await expect.poll(() => member.state.channels[dm.id]).toBeDefined();
    expect(selfTimedOutIn(member.state, dm.id)).toBe(false);
    expect(selfTimedOutIn(owner.state, generalId)).toBe(false);

    member.send(generalId, "hello?");
    await expect
      .poll(() => member.state.pending.find((p) => p.text === "hello?"))
      .toMatchObject({
        refused: true,
        failureReason:
          "You're timed out, so you can't send messages until it ends. You can still read.",
      });
    const said = await owner.loadTimeline(generalId).then(() => {
      owner.send(generalId, "Welcome");
      return expect.poll(() => owner.state.pending.length).toBe(0);
    });
    void said;
    await member.loadTimeline(generalId);
    await expect
      .poll(() => Object.values(member.state.messages).find((m) => m.text === "Welcome"))
      .toBeDefined();
    const message = Object.values(member.state.messages).find((m) => m.text === "Welcome")!;
    expect((await member.toggleReaction(message, "👍"))?.code).toBe("timed_out");

    // Before the microphone is asked for.
    await expect(member.joinHuddle(generalId)).rejects.toThrow(
      "You're timed out, so you can't start or join calls until it ends.",
    );
    expect(member.state.huddleEnded).toBeNull();

    expect(await owner.admin.endTimeout(memberId)).toBeNull();
    await expect.poll(() => member.state.timeout).toBeNull();
    expect(selfTimedOutIn(member.state, generalId)).toBe(false);
  });
});
