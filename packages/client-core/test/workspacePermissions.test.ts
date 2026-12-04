import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { DEFAULT_WORKSPACE_PERMISSIONS } from "@ownbase/protocol";
import {
  Api,
  selfGroupIds,
  selfMayCreateChannel,
  selfMayInvite,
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
  const a = await api.register({ handle: "maya", displayName: "Maya", password: "password123" });
  const b = await api.register({ handle: "sam", displayName: "Sam", password: "password123" });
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
      await owner.setWorkspacePermissions({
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
    await owner.setWorkspacePermissions({ notifyChannel: "admins" });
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

  it("let a member invite only with their own permission, and while the workspace allows", async () => {
    expect(selfMayInvite(member.state)).toBe(false);
    expect(await owner.admin.changePerson(memberId, { canInvite: true })).toBeNull();
    await expect.poll(() => selfMayInvite(member.state)).toBe(true);
    await owner.setWorkspacePermissions({ invitePeople: "admins" });
    await expect.poll(() => selfMayInvite(member.state)).toBe(false);
    expect(selfMayInvite(owner.state)).toBe(true);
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

/** User groups as roles (K33): what a member may do follows the groups they are in. */
describe("permissions held by groups", () => {
  it("follow the member into and out of the group", async () => {
    const leads = await owner.createUserGroup({ handle: "leads", name: "Leads" });
    if (leads instanceof Error) throw leads;
    await owner.setWorkspacePermissions({ createPublicChannels: { groups: [leads.id] } });
    const news = await owner.createChannel({ type: "public", name: "news" });
    if (news instanceof Error) throw news;
    await owner.updateChannel(news.id, { whoCanPost: "managers", postGroups: [leads.id] });
    await expect.poll(() => member.state.channels[news.id]?.postGroups).toEqual([leads.id]);
    await expect
      .poll(() => member.state.workspacePermissions.createPublicChannels)
      .toEqual({ groups: [leads.id] });
    expect(selfMayCreateChannel(member.state, "public")).toBe(false);
    expect(selfMayPostIn(member.state, news.id)).toBe(false);

    await owner.updateUserGroup(leads.id, { memberIds: [memberId] });
    await expect.poll(() => selfMayCreateChannel(member.state, "public")).toBe(true);
    expect(selfMayPostIn(member.state, news.id)).toBe(true);
    expect(selfGroupIds(member.state)).toEqual([leads.id]);
  });
});
