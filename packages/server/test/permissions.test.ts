import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  APP_SCOPES,
  DEFAULT_WORKSPACE_PERMISSIONS,
  PROTOCOL_VERSION,
  type Channel,
  type Invite,
  type ServerToClient,
} from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Workspace permissions and announcement channels (K23): what the owner and
 * admins may keep to themselves, and channels only their managers post in.
 * Each rule is the server's, refused with a code and words.
 */
let server: WorkspaceServer;
let base: string;
type Account = { token: string; id: string };
let maya: Account;
let sam: Account;
let priya: Account;
const sockets: WebSocket[] = [];

async function call<T = any>(path: string, token: string | null, method = "GET", body?: unknown) {
  const res = await fetch(path.startsWith("http") ? path : `${base}${path}`, {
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

async function register(handle: string, inviteCode?: string): Promise<Account> {
  const made = await call<{ token: string; user: { id: string } }>(
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle, password: "password123", ...(inviteCode ? { inviteCode } : {}) },
  );
  return { token: made.data.token, id: made.data.user.id };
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

const permit = (token: string, body: Record<string, string>) =>
  call("/api/admin/workspace/permissions", token, "PUT", body);
const post = (token: string, channelId: string, body: Record<string, unknown>) =>
  call(`/api/channels/${channelId}/messages`, token, "POST", body);
const general = () => server.store.channels.byName("general")!.id;
const texts = (channelId: string) =>
  server.store.messages.list({ channelId, limit: 50 }).map((m) => m.text);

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
  sam = await register("sam");
  priya = await register("priya");
  // Priya is an admin; Sam a member an admin let invite people.
  expect(
    (await call(`/api/admin/users/${priya.id}`, maya.token, "PATCH", { role: "admin" })).status,
  ).toBe(200);
  expect(
    (await call(`/api/admin/users/${sam.id}`, maya.token, "PATCH", { canInvite: true })).status,
  ).toBe(200);
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await server.stop();
});

describe("the workspace's permissions", () => {
  it("start as everyone's, and an admin changes one at a time for everyone to hear", async () => {
    const frames = await connect(sam.token);
    const ready = frames.find((f) => f.type === "ready") as Extract<
      ServerToClient,
      { type: "ready" }
    >;
    expect(ready.workspacePermissions).toEqual(DEFAULT_WORKSPACE_PERMISSIONS);

    const changed = await permit(priya.token, { notifyChannel: "admins" });
    expect(changed).toEqual({
      status: 200,
      data: { permissions: { ...DEFAULT_WORKSPACE_PERMISSIONS, notifyChannel: "admins" } },
    });
    const both = await permit(maya.token, { invitePeople: "admins" });
    expect(both.data.permissions).toEqual({
      ...DEFAULT_WORKSPACE_PERMISSIONS,
      notifyChannel: "admins",
      invitePeople: "admins",
    });
    await expect
      .poll(() =>
        frames.flatMap((f) =>
          f.type === "ephemeral" && f.event.type === "workspace.permissions"
            ? [f.event.permissions]
            : [],
        ),
      )
      .toEqual([
        { ...DEFAULT_WORKSPACE_PERMISSIONS, notifyChannel: "admins" },
        { ...DEFAULT_WORKSPACE_PERMISSIONS, notifyChannel: "admins", invitePeople: "admins" },
      ]);
    // Each change is in the audit log, by what it changed to.
    const audit = server.store.audit
      .list({ limit: 10 })
      .filter((e) => e.action === "workspace.permissions_changed");
    expect(audit.map((e) => [e.actorId, e.details])).toEqual([
      [maya.id, { invitePeople: "admins" }],
      [priya.id, { notifyChannel: "admins" }],
    ]);
  });

  it("are not a member's to change", async () => {
    const refused = await permit(sam.token, { notifyChannel: "admins" });
    expect(refused.status).toBe(403);
    expect(server.store.settings.get("workspacePermissions")).toEqual(
      DEFAULT_WORKSPACE_PERMISSIONS,
    );
  });
});

describe("creating channels", () => {
  it("is kept to owners and admins for the kind the workspace chose", async () => {
    await permit(maya.token, { createPublicChannels: "admins" });
    const refused = await call("/api/channels", sam.token, "POST", {
      type: "public",
      name: "lunch",
    });
    expect(refused).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "channel_creation_restricted",
        message: "Only owners and admins can create public channels here.",
      }),
    });
    expect(server.store.channels.byName("lunch")).toBeNull();
    // A private one is still Sam's to make, and a direct message always is.
    const privately = await call("/api/channels", sam.token, "POST", {
      type: "private",
      name: "lunch",
    });
    expect(privately.status).toBe(201);
    const direct = await call("/api/channels", sam.token, "POST", {
      type: "dm",
      memberIds: [maya.id],
    });
    expect(direct.status).toBe(201);
    // An admin makes either.
    expect(
      (await call("/api/channels", priya.token, "POST", { type: "public", name: "news" })).status,
    ).toBe(201);

    await permit(maya.token, { createPrivateChannels: "admins" });
    const secret = await call("/api/channels", sam.token, "POST", {
      type: "private",
      name: "secret",
    });
    expect(secret.status).toBe(403);
    expect(secret.data.message).toBe("Only owners and admins can create private channels here.");
  });
});

describe("@channel and @here", () => {
  it("are refused, not posted as plain words, from a member while kept to admins", async () => {
    await permit(maya.token, { notifyChannel: "admins" });
    const channelId = general();
    for (const token of ["<!channel>", "<!here>", "<!everyone>"]) {
      const refused = await post(sam.token, channelId, { text: `${token} lunch?` });
      expect(refused).toEqual({
        status: 403,
        data: expect.objectContaining({
          error: "broadcast_restricted",
          message: "Only owners and admins can notify the whole channel here.",
        }),
      });
    }
    expect(texts(channelId)).toEqual([]);
    // In a thread too, and when scheduled.
    const root = await post(maya.token, channelId, { text: "Plans?" });
    const reply = await post(sam.token, channelId, {
      text: "<!here> lunch?",
      threadRootId: root.data.message.id,
    });
    expect(reply.data.error).toBe("broadcast_restricted");
    const later = await call(`/api/channels/${channelId}/scheduled`, sam.token, "POST", {
      text: "<!channel> lunch?",
      sendAt: Date.now() + 60_000,
    });
    expect(later.data.error).toBe("broadcast_restricted");
    // Words without the mention go, and an admin's mention does.
    expect((await post(sam.token, channelId, { text: "lunch?" })).status).toBe(201);
    expect((await post(priya.token, channelId, { text: "<!channel> lunch at 1" })).status).toBe(
      201,
    );
  });

  it("are refused when an edit adds them, and kept when they were there before", async () => {
    const channelId = general();
    const early = await post(sam.token, channelId, { text: "<!here> standup" });
    const plain = await post(sam.token, channelId, { text: "lunch?" });
    await permit(maya.token, { notifyChannel: "admins" });

    const added = await call(`/api/messages/${plain.data.message.id}`, sam.token, "PATCH", {
      text: "<!channel> lunch?",
      expectedText: "lunch?",
    });
    expect(added.data.error).toBe("broadcast_restricted");
    const kept = await call(`/api/messages/${early.data.message.id}`, sam.token, "PATCH", {
      text: "<!here> standup moved",
      expectedText: "<!here> standup",
    });
    expect(kept.status).toBe(200);
  });

  it("are only words in a direct message, and stay a guest's while everyone's", async () => {
    await permit(maya.token, { notifyChannel: "admins" });
    const dm = await call<{ channel: Channel }>("/api/channels", sam.token, "POST", {
      type: "dm",
      memberIds: [maya.id],
    });
    expect((await post(sam.token, dm.data.channel.id, { text: "<!here> hi" })).status).toBe(201);

    await permit(maya.token, { notifyChannel: "everyone" });
    server.setAccessPolicy("guest_allowed");
    const guest = await call<{ token: string }>("/api/auth/guest", null, "POST", {
      displayName: "Visitor",
    });
    expect((await post(guest.data.token, general(), { text: "<!here> hello" })).status).toBe(201);
    await permit(maya.token, { notifyChannel: "admins" });
    expect((await post(guest.data.token, general(), { text: "<!here> again" })).status).toBe(403);
  });
});

describe("inviting people", () => {
  it("is kept to owners and admins whatever a member's own permission says", async () => {
    const before = await call<{ invite: Invite }>("/api/invites", sam.token, "POST", {});
    expect(before.status).toBe(201);
    await permit(maya.token, { invitePeople: "admins" });

    const refused = await call("/api/invites", sam.token, "POST", {});
    expect(refused).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "invite_permission_required",
        message: "Only owners and admins can invite people to this workspace.",
      }),
    });
    // The code Sam made before stops working, as when his own permission is taken away.
    expect(server.store.accounts.getInvite(before.data.invite.code)?.status).toBe(
      "creator_not_permitted",
    );
    expect((await call("/api/invites", priya.token, "POST", {})).status).toBe(201);

    // Opened again, Sam's code and his permission work as before.
    await permit(maya.token, { invitePeople: "everyone" });
    expect(server.store.accounts.getInvite(before.data.invite.code)?.status).toBe("active");
    expect((await call("/api/invites", sam.token, "POST", {})).status).toBe(201);
  });

  it("still needs a member's own permission while everyone may", async () => {
    const alex = await register("alex");
    const refused = await call("/api/invites", alex.token, "POST", {});
    expect(refused.status).toBe(403);
    expect(refused.data.message).toBe(
      "Only people an administrator has allowed can create invite codes.",
    );
  });
});

describe("an announcement channel", () => {
  async function announcements() {
    const made = await call<{ channel: Channel }>("/api/channels", maya.token, "POST", {
      type: "public",
      name: "announcements",
    });
    const channelId = made.data.channel.id;
    const set = await call<{ channel: Channel }>(
      `/api/channels/${channelId}`,
      maya.token,
      "PATCH",
      {
        whoCanPost: "managers",
      },
    );
    expect(set.status).toBe(200);
    expect(set.data.channel.whoCanPost).toBe("managers");
    return channelId;
  }

  it("is only its managers' and admins' to post in", async () => {
    const channelId = await announcements();
    const refused = await post(sam.token, channelId, { text: "Hi all" });
    expect(refused).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "posting_restricted",
        message: "Only channel managers and admins post here. You can reply in threads.",
      }),
    });
    expect((await post(priya.token, channelId, { text: "From an admin" })).status).toBe(201);
    // A manager Maya names posts too.
    await call(`/api/channels/${channelId}/managers/${sam.id}`, maya.token, "PATCH", {
      manager: true,
    });
    expect((await post(sam.token, channelId, { text: "Now I can" })).status).toBe(201);
    expect(texts(channelId)).toEqual(["Now I can", "From an admin"]);
  });

  it("lets everyone react and reply in threads, but not send a reply to the channel", async () => {
    const channelId = await announcements();
    const root = (await post(maya.token, channelId, { text: "Launch on Friday" })).data.message;
    const reply = await post(sam.token, channelId, { text: "Great!", threadRootId: root.id });
    expect(reply.status).toBe(201);
    const react = await call(`/api/messages/${root.id}/reactions/tada`, sam.token, "PUT");
    expect(react.status).toBe(200);

    const loud = await post(sam.token, channelId, {
      text: "Great!",
      threadRootId: root.id,
      alsoSendToChannel: true,
    });
    expect(loud.data).toMatchObject({
      error: "posting_restricted",
      message: "Only channel managers and admins post here. Send your reply to the thread only.",
    });
    const scheduled = await call(`/api/channels/${channelId}/scheduled`, sam.token, "POST", {
      text: "Later",
      sendAt: Date.now() + 60_000,
    });
    expect(scheduled.data.error).toBe("posting_restricted");
  });

  it("is set by whoever manages the channel, and opened again the same way", async () => {
    const channelId = await announcements();
    const refused = await call(`/api/channels/${channelId}`, sam.token, "PATCH", {
      whoCanPost: "everyone",
    });
    expect(refused.data.error).toBe("channel_management_required");
    const opened = await call<{ channel: Channel }>(
      `/api/channels/${channelId}`,
      maya.token,
      "PATCH",
      {
        whoCanPost: "everyone",
      },
    );
    expect(opened.data.channel.whoCanPost).toBeUndefined();
    expect((await post(sam.token, channelId, { text: "Hi all" })).status).toBe(201);
  });

  it("takes posts from an app added to it, and refuses one that was not", async () => {
    const channelId = await announcements();
    const made = await call<{ app: { id: string }; botUser: { id: string }; token: string }>(
      "/api/apps",
      maya.token,
      "POST",
      { name: "Deployer", scopes: APP_SCOPES },
    );
    const bot = made.data.token;
    // Not added: Slack's chat:write.public reaches public channels, but not this one.
    const outside = await call("/api/chat.postMessage", bot, "POST", {
      channel: channelId,
      text: "Deployed",
    });
    expect(outside.data).toEqual({ ok: false, error: "restricted_action" });

    await call(`/api/channels/${channelId}/invite-member`, maya.token, "POST", {
      userId: made.data.botUser.id,
    });
    const inside = await call("/api/chat.postMessage", bot, "POST", {
      channel: channelId,
      text: "Deployed",
    });
    expect(inside.data.ok).toBe(true);
    expect(texts(channelId)).toEqual(["Deployed"]);
  });
});
