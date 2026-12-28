import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient, mentionsElsewhere, unreadRemovalCount } from "../src/index.js";

/**
 * Notes that someone else removed this account from a channel, as a client
 * keeps them for Activity, against a real server.
 */
let server: WorkspaceServer;
let client: WorkspaceClient;
let other: WorkspaceClient;
let owner: Api;
let ownerId: string;
let memberId: string;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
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
  ownerId = a.user.id;
  memberId = b.user.id;
  // One account on two devices.
  client = new WorkspaceClient(base, b.token);
  other = new WorkspaceClient(base, b.token);
  client.connect();
  other.connect();
  await expect.poll(() => client.state.status).toBe("online");
  await expect.poll(() => other.state.status).toBe("online");
});

afterEach(async () => {
  client?.destroy();
  other?.destroy();
  await server?.stop();
});

const joined = async (name: string) => {
  const { channel } = await owner.call(endpoints.createChannel, { body: { type: "public", name } });
  await client.api.call(endpoints.joinChannel, { params: { id: channel.id } });
  await expect.poll(() => channel.id in client.state.memberships).toBe(true);
  return channel;
};

describe("notes of removals", () => {
  it("arrive as someone removes this account, and reading one clears it everywhere", async () => {
    expect(client.state.channelRemovals).toEqual({});
    const design = await joined("design");
    await owner.call(endpoints.removeChannelMember, {
      params: { id: design.id, userId: memberId },
    });

    await expect.poll(() => unreadRemovalCount(client.state)).toBe(1);
    const [note] = Object.values(client.state.channelRemovals);
    expect(note).toMatchObject({
      channelId: design.id,
      channelName: "design",
      channelType: "public",
      removedBy: ownerId,
    });
    await expect.poll(() => unreadRemovalCount(other.state)).toBe(1);

    expect(await client.readMarks.readChannelRemovals([note!.id])).toBeNull();
    expect(client.state.channelRemovals).toEqual({});
    await expect.poll(() => unreadRemovalCount(other.state)).toBe(0);
    // Read again, as another device did first: nothing to do.
    expect(await client.readMarks.readChannelRemovals([note!.id])).toBeNull();
  });

  it("leave no mention in the badge from the channel this account can no longer read", async () => {
    const design = await joined("design");
    await owner.call(endpoints.sendMessage, {
      params: { id: design.id },
      body: { text: `<@${memberId}> have a look`, nonce: "look" },
    });
    for (const each of [client, other])
      await expect.poll(() => mentionsElsewhere(each.state, null)).toBe(1);
    await owner.call(endpoints.removeChannelMember, {
      params: { id: design.id, userId: memberId },
    });
    for (const each of [client, other])
      await expect.poll(() => mentionsElsewhere(each.state, null)).toBe(0);
  });
});
