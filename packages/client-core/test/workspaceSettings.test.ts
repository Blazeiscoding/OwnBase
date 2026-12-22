import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient } from "../src/index.js";

let server: WorkspaceServer;
let owner: Api;
let member: WorkspaceClient;
/** The owner's own client, on another device than `owner`. */
let ownerElsewhere: WorkspaceClient;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    workspaceName: "Rocket Team",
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
  member = new WorkspaceClient(base, b.token);
  ownerElsewhere = new WorkspaceClient(base, a.token);
  member.connect();
  ownerElsewhere.connect();
  await expect.poll(() => member.state.status).toBe("online");
  await expect.poll(() => ownerElsewhere.state.status).toBe("online");
});

afterEach(async () => {
  member?.destroy();
  ownerElsewhere?.destroy();
  await server?.stop();
});

describe("the workspace's name and who may join", () => {
  it("follow a change an admin makes, on every device and for everyone", async () => {
    expect(await owner.call(endpoints.renameWorkspace, { body: { name: "  Blue Team " } })).toEqual(
      { workspaceName: "Blue Team" },
    );
    expect(
      await owner.call(endpoints.setAccessPolicy, { body: { accessPolicy: "guest_allowed" } }),
    ).toEqual({
      accessPolicy: "guest_allowed",
    });
    for (const client of [member, ownerElsewhere]) {
      await expect.poll(() => client.state.workspaceName).toBe("Blue Team");
      await expect.poll(() => client.state.accessPolicy).toBe("guest_allowed");
    }
    // As the host's change does: the same events, from the same rule.
    server.setAccessPolicy("invite_only");
    await expect.poll(() => member.state.accessPolicy).toBe("invite_only");
  });

  it("are refused to a member, who sees nothing change", async () => {
    expect(await member.settings.renameWorkspace("Taken Over")).toMatchObject({
      code: "admin_only",
    });
    expect(await member.settings.setAccessPolicy("guest_allowed")).toMatchObject({
      code: "admin_only",
    });
    expect(member.state.workspaceName).toBe("Rocket Team");
    expect(member.state.accessPolicy).toBe("account_required");
  });
});
