import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints, DEFAULT_WORKSPACE_PERMISSIONS } from "@ownbase/protocol";
import {
  Api,
  selfGroupIds,
  selfMayChangePins,
  selfMayCreateChannel,
  selfMayNotifyChannel,
  selfMayPostIn,
  WorkspaceClient,
} from "../src/index.js";

let server: WorkspaceServer;
let owner: WorkspaceClient;
let member: WorkspaceClient;
let memberId: string;

beforeEach(async () => {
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
  const a = await api.call(endpoints.register, {
    body: { handle: "maya", displayName: "Maya", password: "password123" },
  });
  const b = await api.call(endpoints.register, {
    body: { handle: "sam", displayName: "Sam", password: "password123" },
  });
  memberId = b.user.id;
  owner = new WorkspaceClient(base, a.token);
  member = new WorkspaceClient(base, b.token);
  owner.connect();
  member.connect();
  await expect.poll(() => member.state.status).toBe("online");
  await expect.poll(() => owner.state.status).toBe("online");
});

afterEach(async () => {
  owner?.destroy();
  member?.destroy();
  await server?.stop();
});

/**
 * Workspace permissions (K23): the snapshot gives them, every change reaches
 * everyone, and what a member may do follows at once.
 */
describe("workspace permissions", () => {
  it("follow what an admin keeps to the owner and admins", async () => {
    expect(member.state.workspacePermissions).toEqual(DEFAULT_WORKSPACE_PERMISSIONS);
    expect(selfMayNotifyChannel(member.state)).toBe(true);
    expect(selfMayCreateChannel(member.state, "public")).toBe(true);

    expect(
      await owner.settings.setWorkspacePermissions({
        notifyChannel: "admins",
        createPublicChannels: "admins",
      }),
    ).toBeNull();
    expect(owner.state.workspacePermissions.notifyChannel).toBe("admins");
    await expect.poll(() => member.state.workspacePermissions.notifyChannel).toBe("admins");
    expect(selfMayNotifyChannel(member.state)).toBe(false);
    expect(selfMayNotifyChannel(owner.state)).toBe(true);
    expect(selfMayCreateChannel(member.state, "public")).toBe(false);
    expect(selfMayCreateChannel(member.state, "private")).toBe(true);
    expect(selfMayCreateChannel(member.state)).toBe(true);
  });

  it("say why a send was refused, and keep its words", async () => {
    await owner.settings.setWorkspacePermissions({ notifyChannel: "admins" });
    await expect.poll(() => member.state.workspacePermissions.notifyChannel).toBe("admins");
    const general = Object.values(member.state.channels).find((c) => c.name === "general")!;
    member.send(general.id, "<!channel> lunch?");
    await expect
      .poll(() => member.state.pending.find((p) => p.text === "<!channel> lunch?"))
      .toMatchObject({
        failed: true,
        refused: true,
        failureReason: "Only owners and admins can notify the whole channel here.",
      });
  });
});

describe("an announcement channel", () => {
  it("is posted in by those who manage it, and only replied to by others", async () => {
    const channel = await owner.createChannel({ type: "public", name: "announcements" });
    if (channel instanceof Error) throw channel;
    await expect.poll(() => channel.id in member.state.memberships).toBe(true);
    expect(selfMayPostIn(member.state, channel.id)).toBe(true);

    expect(await owner.updateChannel(channel.id, { whoCanPost: "managers" })).toBeNull();
    await expect.poll(() => member.state.channels[channel.id]?.whoCanPost).toBe("managers");
    expect(selfMayPostIn(member.state, channel.id)).toBe(false);
    expect(selfMayPostIn(owner.state, channel.id)).toBe(true);
  });
});

/** The Pin action shows where the server would take it, and nowhere else. */
describe("changing pins", () => {
  it("follows the server: not in an announcement channel, an archived one or a time out", async () => {
    const channel = await owner.createChannel({ type: "public", name: "news" });
    if (channel instanceof Error) throw channel;
    await expect.poll(() => channel.id in member.state.memberships).toBe(true);
    expect(selfMayChangePins(member.state, channel.id)).toBe(true);
    owner.send(channel.id, "Launch on Friday");
    await expect.poll(() => owner.state.pending.length).toBe(0);
    await member.history.loadTimeline(channel.id);
    await expect
      .poll(() => Object.values(member.state.messages).find((m) => m.text === "Launch on Friday"))
      .toBeDefined();
    const message = Object.values(member.state.messages).find(
      (m) => m.text === "Launch on Friday",
    )!;

    expect(await owner.updateChannel(channel.id, { whoCanPost: "managers" })).toBeNull();
    await expect.poll(() => member.state.channels[channel.id]?.whoCanPost).toBe("managers");
    expect(selfMayChangePins(member.state, channel.id)).toBe(false);
    expect((await member.messages.togglePin(message))?.code).toBe("posting_restricted");
    expect(selfMayChangePins(owner.state, channel.id)).toBe(true);

    expect(await owner.updateChannel(channel.id, { whoCanPost: "everyone" })).toBeNull();
    await expect.poll(() => selfMayChangePins(member.state, channel.id)).toBe(true);
    const timeout = await owner.admin.timeOut(memberId, 3600);
    if (!timeout || timeout instanceof Error) throw new Error("not timed out");
    await expect.poll(() => member.state.timeout).not.toBeNull();
    expect(selfMayChangePins(member.state, channel.id)).toBe(false);
    expect((await member.messages.togglePin(message))?.code).toBe("timed_out");
    expect(await owner.admin.timeOut(memberId, 0)).toBeNull();
    await expect.poll(() => member.state.timeout).toBeNull();
    expect(selfMayChangePins(member.state, channel.id)).toBe(true);

    expect(await owner.updateChannel(channel.id, { archived: true })).toBeNull();
    await expect.poll(() => member.state.channels[channel.id]?.archived).toBe(true);
    expect(selfMayChangePins(member.state, channel.id)).toBe(false);
    expect(selfMayChangePins(owner.state, channel.id)).toBe(false);
  });
});

/** User groups as roles (K33): what a member may do follows the groups they are in. */
describe("permissions held by groups", () => {
  it("follow the member into and out of the group", async () => {
    const leads = await owner.settings.createUserGroup({ handle: "leads", name: "Leads" });
    if (leads instanceof Error) throw leads;
    await owner.settings.setWorkspacePermissions({ createPublicChannels: { groups: [leads.id] } });
    const news = await owner.createChannel({ type: "public", name: "news" });
    if (news instanceof Error) throw news;
    await owner.updateChannel(news.id, { whoCanPost: "managers", postGroups: [leads.id] });
    await expect.poll(() => member.state.channels[news.id]?.postGroups).toEqual([leads.id]);
    await expect
      .poll(() => member.state.workspacePermissions.createPublicChannels)
      .toEqual({ groups: [leads.id] });
    expect(selfMayCreateChannel(member.state, "public")).toBe(false);
    expect(selfMayPostIn(member.state, news.id)).toBe(false);

    await owner.settings.updateUserGroup(leads.id, { memberIds: [memberId] });
    await expect.poll(() => selfMayCreateChannel(member.state, "public")).toBe(true);
    expect(selfMayPostIn(member.state, news.id)).toBe(true);
    expect(selfGroupIds(member.state)).toEqual([leads.id]);
  });
});
