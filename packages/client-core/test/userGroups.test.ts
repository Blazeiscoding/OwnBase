import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient } from "../src/index.js";

let server: WorkspaceServer;
let base: string;
let memberId: string;
let owner: WorkspaceClient;
let member: WorkspaceClient;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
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
  memberId = b.user.id;
  owner = new WorkspaceClient(base, a.token);
  member = new WorkspaceClient(base, b.token);
  owner.connect();
  member.connect();
  await expect.poll(() => owner.state.status).toBe("online");
  await expect.poll(() => member.state.status).toBe("online");
});

afterEach(async () => {
  owner?.destroy();
  member?.destroy();
  await server?.stop();
});

/**
 * User groups (J13): the list comes with the snapshot and follows every
 * change an admin makes, here at once and on everyone else's devices live.
 */
describe("user groups", () => {
  it("follow what an admin makes, changes and deletes", async () => {
    const made = await owner.settings.createUserGroup({ handle: "design", name: "Design" });
    if (made instanceof Error) throw made;
    expect(owner.state.userGroups[made.id]).toEqual(made);
    await expect.poll(() => member.state.userGroups[made.id]).toEqual(made);

    const changed = await owner.settings.updateUserGroup(made.id, { memberIds: [memberId] });
    if (changed instanceof Error) throw changed;
    expect(changed.memberIds).toEqual([memberId]);
    await expect.poll(() => member.state.userGroups[made.id]?.memberIds).toEqual([memberId]);

    expect(await owner.settings.deleteUserGroup(made.id)).toBeNull();
    expect(owner.state.userGroups).toEqual({});
    await expect.poll(() => member.state.userGroups).toEqual({});
  });
});
