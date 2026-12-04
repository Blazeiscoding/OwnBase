import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  DEFAULT_WORKSPACE_PERMISSIONS,
  PROTOCOL_VERSION,
  type Channel,
  type EphemeralEvent,
  type Invite,
  type ServerToClient,
  type UserGroup,
  type WorkspaceEvent,
} from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * User groups as roles (K33): a workspace permission or an announcement
 * channel can name groups, whose full members then may as owners and admins
 * do; a group has a colour and default channels its new people join; and
 * deleting a group takes away what it held, in the same change.
 */
let server: WorkspaceServer;
let base: string;
type Account = { token: string; id: string };
let maya: Account; // the owner
let ana: Account; // in @leads
let sam: Account; // in no group
const sockets: WebSocket[] = [];

async function call<T = any>(path: string, token: string | null, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (text.startsWith("{") ? JSON.parse(text) : text) as T };
}

async function register(handle: string): Promise<Account> {
  const made = await call<{ token: string; user: { id: string } }>(
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle, password: "password123" },
  );
  return { token: made.data.token, id: made.data.user.id };
}

async function joinAsGuest(): Promise<Account> {
  server.setAccessPolicy("guest_allowed");
  const joined = await call<{ token: string }>("/api/auth/guest", null, "POST", {
    displayName: "Visitor",
  });
  const id = server.store.people.list().find((u) => u.role === "guest")!.id;
  return { token: joined.data.token, id };
}

async function connect(token: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return frames;
}

/** Every event a socket was told, kept in the log or not. */
const events = (frames: ServerToClient[]) =>
  frames.flatMap((f): (WorkspaceEvent | EphemeralEvent)[] =>
    f.type === "event" ? [f.envelope.event] : f.type === "ephemeral" ? [f.event] : [],
  );
const permit = (body: Record<string, unknown>, token = maya.token) =>
  call("/api/admin/workspace/permissions", token, "PUT", body);
const makeGroup = async (body: Record<string, unknown>) => {
  const made = await call<{ group: UserGroup }>("/api/admin/groups", maya.token, "POST", body);
  expect(made.status, JSON.stringify(made.data)).toBe(201);
  return made.data.group;
};
const changeGroup = (id: string, body: Record<string, unknown>) =>
  call<{ group: UserGroup }>(`/api/admin/groups/${id}`, maya.token, "PATCH", body);
const makeChannel = async (
  name: string,
  type: "public" | "private" = "public",
  token = maya.token,
) => {
  const made = await call<{ channel: Channel }>("/api/channels", token, "POST", { type, name });
  expect(made.status, JSON.stringify(made.data)).toBe(201);
  return made.data.channel.id;
};
const post = (token: string, channelId: string, body: Record<string, unknown>) =>
  call(`/api/channels/${channelId}/messages`, token, "POST", body);
const general = () => server.store.channels.byName("general")!.id;
const inChannel = (channelId: string, userId: string) =>
  server.store.channels.isMember(channelId, userId);

let leads: UserGroup;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    accessPolicy: "account_required",
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  maya = await register("maya");
  ana = await register("ana");
  sam = await register("sam");
  leads = await makeGroup({ handle: "leads", name: "Leads", memberIds: [ana.id] });
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await server.stop();
});

describe("a permission that names groups", () => {
  it("lets the group's people create channels, and refuses others with K23's words", async () => {
    const set = await permit({ createPublicChannels: { groups: [leads.id] } });
    expect(set).toEqual({
      status: 200,
      data: {
        permissions: {
          ...DEFAULT_WORKSPACE_PERMISSIONS,
          createPublicChannels: { groups: [leads.id] },
        },
      },
    });
    expect(
      (await call("/api/channels", ana.token, "POST", { type: "public", name: "plans" })).status,
    ).toBe(201);
    const refused = await call("/api/channels", sam.token, "POST", {
      type: "public",
      name: "mine",
    });
    expect(refused).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "channel_creation_restricted",
        message: "Only owners, admins and @leads can create public channels here.",
      }),
    });
    // Private channels are still everyone's.
    expect(
      (await call("/api/channels", sam.token, "POST", { type: "private", name: "own" })).status,
    ).toBe(201);
  });

  it("gives a guest in the group nothing", async () => {
    const guest = await joinAsGuest();
    await changeGroup(leads.id, { memberIds: [ana.id, guest.id] });
    await permit({ notifyChannel: { groups: [leads.id] } });
    const refused = await post(guest.token, general(), { text: "<!here> hello" });
    expect(refused).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "broadcast_restricted",
        message: "Only owners, admins and @leads can notify the whole channel here.",
      }),
    });
    expect((await post(ana.token, general(), { text: "<!here> lunch?" })).status).toBe(201);
    expect((await post(sam.token, general(), { text: "<!channel> lunch?" })).status).toBe(403);
  });

  it("lets the group invite, and stops others' invite links while it holds inviting", async () => {
    for (const person of [ana, sam])
      await call(`/api/admin/users/${person.id}`, maya.token, "PATCH", { canInvite: true });
    const samsLink = await call<{ invite: Invite }>("/api/invites", sam.token, "POST", {});
    expect(samsLink.status).toBe(201);

    await permit({ invitePeople: { groups: [leads.id] } });
    expect((await call("/api/invites", ana.token, "POST", {})).status).toBe(201);
    const refused = await call("/api/invites", sam.token, "POST", {});
    expect(refused.data).toMatchObject({
      error: "invite_permission_required",
      message: "Only owners, admins and @leads can invite people to this workspace.",
    });
    const code = samsLink.data.invite.code;
    expect(server.store.accounts.getInvite(code)?.status).toBe("creator_not_permitted");

    // Putting Sam in the group brings his link back.
    await changeGroup(leads.id, { memberIds: [ana.id, sam.id] });
    expect(server.store.accounts.getInvite(code)?.status).toBe("active");
  });

  it("keeps naming no group to owners and admins, refuses a group that is gone, and is told to everyone", async () => {
    const frames = await connect(sam.token);
    expect((await permit({ notifyChannel: { groups: [] } })).data.permissions.notifyChannel).toBe(
      "admins",
    );
    const gone = await permit({ notifyChannel: { groups: ["01NOSUCHGROUP"] } });
    expect(gone).toMatchObject({ status: 400, data: { error: "group_not_found" } });
    await permit({ notifyChannel: { groups: [leads.id, leads.id] } });
    await expect
      .poll(() =>
        events(frames).some(
          (e) =>
            e.type === "workspace.permissions" &&
            JSON.stringify(e.permissions.notifyChannel) === JSON.stringify({ groups: [leads.id] }),
        ),
      )
      .toBe(true);
    // As kept: a fresh snapshot reads it back.
    const again = (await connect(ana.token)).find((f) => f.type === "ready") as Extract<
      ServerToClient,
      { type: "ready" }
    >;
    expect(again.workspacePermissions.notifyChannel).toEqual({ groups: [leads.id] });
    // Members cannot change permissions, whatever group they are in.
    expect((await permit({ notifyChannel: "everyone" }, ana.token)).status).toBe(403);
  });
});

describe("an announcement channel that names groups", () => {
  async function news(groups: string[]) {
    const channelId = await makeChannel("news");
    const set = await call<{ channel: Channel }>(
      `/api/channels/${channelId}`,
      maya.token,
      "PATCH",
      {
        whoCanPost: "managers",
        postGroups: groups,
      },
    );
    expect(set.status).toBe(200);
    return { channelId, channel: set.data.channel };
  }

  it("takes posts from the group's people and refuses others, naming the groups", async () => {
    const comms = await makeGroup({ handle: "comms", name: "Comms", memberIds: [ana.id] });
    const { channelId, channel } = await news([comms.id]);
    expect(channel.postGroups).toEqual([comms.id]);
    expect((await post(ana.token, channelId, { text: "Launch on Friday" })).status).toBe(201);
    const refused = await post(sam.token, channelId, { text: "Me too" });
    expect(refused.data).toMatchObject({
      error: "posting_restricted",
      message: "Only channel managers, admins and @comms post here. You can reply in threads.",
    });
    const root = server.store.messages.list({ channelId, limit: 5 })[0]!;
    expect((await post(sam.token, channelId, { text: "Nice", threadRootId: root.id })).status).toBe(
      201,
    );
  });

  it("forgets its groups when everyone may post again", async () => {
    const { channelId } = await news([leads.id]);
    const open = await call<{ channel: Channel }>(
      `/api/channels/${channelId}`,
      maya.token,
      "PATCH",
      {
        whoCanPost: "everyone",
      },
    );
    expect(open.data.channel.postGroups).toBeUndefined();
    const closed = await call<{ channel: Channel }>(
      `/api/channels/${channelId}`,
      maya.token,
      "PATCH",
      { whoCanPost: "managers" },
    );
    expect(closed.data.channel.postGroups).toBeUndefined();
    expect((await post(ana.token, channelId, { text: "Hi" })).status).toBe(403);
  });

  it("refuses a group that is gone", async () => {
    const channelId = await makeChannel("news");
    const refused = await call(`/api/channels/${channelId}`, maya.token, "PATCH", {
      whoCanPost: "managers",
      postGroups: ["01NOSUCHGROUP"],
    });
    expect(refused).toMatchObject({ status: 400, data: { error: "group_not_found" } });
  });
});

describe("a group's default channels", () => {
  it("take in people added to the group, and keep them when they leave it", async () => {
    const crit = await makeChannel("design-crit");
    const secret = await makeChannel("design-private", "private");
    await call(`/api/channels/${crit}/leave`, sam.token, "POST");
    expect(inChannel(crit, sam.id)).toBe(false);
    const design = await makeGroup({
      handle: "design",
      name: "Design",
      color: "teal",
      channelIds: [crit, secret],
    });
    expect(design).toMatchObject({ color: "teal", channelIds: [crit, secret].sort() });

    const frames = await connect(sam.token);
    const added = await changeGroup(design.id, { memberIds: [sam.id] });
    expect(added.status).toBe(200);
    expect(inChannel(crit, sam.id)).toBe(true);
    expect(inChannel(secret, sam.id)).toBe(true);
    await expect
      .poll(() =>
        events(frames).some(
          (e) => e.type === "member.joined" && e.channelId === secret && e.userId === sam.id,
        ),
      )
      .toBe(true);

    // Leaving the group leaves him where he is, as in Slack.
    await changeGroup(design.id, { memberIds: [] });
    expect(inChannel(crit, sam.id)).toBe(true);
    expect(inChannel(secret, sam.id)).toBe(true);
  });

  it("take in everyone in the group when a channel is added, but not back into one they left", async () => {
    const crit = await makeChannel("design-crit");
    const design = await makeGroup({
      handle: "design",
      name: "Design",
      memberIds: [ana.id, sam.id],
      channelIds: [crit],
    });
    await call(`/api/channels/${crit}/leave`, sam.token, "POST");
    const reviews = await makeChannel("reviews", "private");
    await changeGroup(design.id, { channelIds: [crit, reviews], name: "Design team" });
    expect(inChannel(reviews, ana.id)).toBe(true);
    expect(inChannel(reviews, sam.id)).toBe(true);
    expect(inChannel(crit, sam.id)).toBe(false);
  });

  it("are only channels the admin could add people to", async () => {
    const theirs = await makeChannel("theirs", "private", ana.token);
    const refused = await call("/api/admin/groups", maya.token, "POST", {
      handle: "design",
      name: "Design",
      channelIds: [theirs],
    });
    expect(refused).toMatchObject({ status: 400, data: { error: "invalid_group_channel" } });
    const archived = await makeChannel("old");
    await call(`/api/channels/${archived}`, maya.token, "PATCH", { archived: true });
    const old = await call("/api/admin/groups", maya.token, "POST", {
      handle: "design",
      name: "Design",
      channelIds: [archived],
    });
    expect(old.data).toMatchObject({
      error: "invalid_group_channel",
      message: "#old is archived. Choose another channel.",
    });
  });

  it("never put a guest in a private one", async () => {
    const guest = await joinAsGuest();
    const open = await makeChannel("open-crit");
    const secret = await makeChannel("secret-crit", "private");
    await makeGroup({
      handle: "visitors",
      name: "Visitors",
      memberIds: [guest.id],
      channelIds: [open, secret],
    });
    expect(inChannel(open, guest.id)).toBe(true);
    expect(inChannel(secret, guest.id)).toBe(false);
  });
});

describe("a group's colour", () => {
  it("is one of the fixed set, and can be taken away", async () => {
    const changed = await changeGroup(leads.id, { color: "purple" });
    expect(changed.data.group.color).toBe("purple");
    expect((await changeGroup(leads.id, { color: "chartreuse" })).status).toBe(400);
    const cleared = await changeGroup(leads.id, { color: null });
    expect(cleared.data.group).not.toHaveProperty("color");
  });
});

describe("deleting a group", () => {
  it("takes away what it held in the same change, and tells everyone", async () => {
    const comms = await makeGroup({ handle: "comms", name: "Comms", memberIds: [ana.id] });
    await permit({
      createPublicChannels: { groups: [leads.id, comms.id] },
      notifyChannel: { groups: [leads.id] },
    });
    const channelId = await makeChannel("news");
    await call(`/api/channels/${channelId}`, maya.token, "PATCH", {
      whoCanPost: "managers",
      postGroups: [leads.id, comms.id],
    });
    const frames = await connect(sam.token);

    expect((await call(`/api/admin/groups/${leads.id}`, maya.token, "DELETE")).status).toBe(200);
    expect(server.store.settings.get("workspacePermissions")).toEqual({
      ...DEFAULT_WORKSPACE_PERMISSIONS,
      createPublicChannels: { groups: [comms.id] },
      notifyChannel: "admins",
    });
    expect(server.store.channels.get(channelId)!.postGroups).toEqual([comms.id]);
    await expect
      .poll(
        () =>
          events(frames).filter(
            (e) =>
              (e.type === "channel.updated" && e.channel.id === channelId) ||
              e.type === "workspace.permissions",
          ).length,
      )
      .toBe(2);
    const [entry] = server.store.audit.list({ limit: 1 });
    expect(entry).toMatchObject({
      action: "group.deleted",
      details: {
        handle: "leads",
        permissions: "createPublicChannels, notifyChannel",
        postingIn: 1,
      },
    });

    // The last group gone leaves posting to managers and admins.
    await call(`/api/admin/groups/${comms.id}`, maya.token, "DELETE");
    expect(server.store.channels.get(channelId)!.postGroups).toBeUndefined();
    expect(server.store.channels.get(channelId)!.whoCanPost).toBe("managers");
  });
});
