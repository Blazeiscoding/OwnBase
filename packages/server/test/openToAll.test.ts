import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "../src/index.js";

/**
 * What a desktop host changes while its workspace runs, when it opens the
 * workspace to all through a tunnel and closes it again.
 */
describe("a workspace opened to all while it runs", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string | undefined;
  let base = "";

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  });

  async function start() {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-open-"));
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
    });
    base = `http://127.0.0.1:${server.port}`;
  }

  async function serverInfo() {
    return (await (await fetch(`${base}/api/server-info`)).json()) as {
      publicUrl?: string;
      requiresInvite: boolean;
      requiresClaim: boolean;
    };
  }

  function register(handle: string, extra: Record<string, string> = {}) {
    return fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle, displayName: handle, password: "password123", ...extra }),
    });
  }

  it("tells clients the address it was given, and stops once it is taken away", async () => {
    await start();
    expect((await serverInfo()).publicUrl).toBeUndefined();
    server!.setPublicUrl("https://open-to-all-test.trycloudflare.com/");
    expect((await serverInfo()).publicUrl).toBe("https://open-to-all-test.trycloudflare.com");
    server!.setPublicUrl(null);
    expect((await serverInfo()).publicUrl).toBeUndefined();
  });

  it("stops treating this machine as local while it is reachable through the tunnel", async () => {
    await start();
    // Through a tunnel every request arrives from this machine, so an
    // ownerless workspace must ask for its claim code from everyone.
    server!.setPublicUrl("https://open-to-all-test.trycloudflare.com");
    expect((await serverInfo()).requiresClaim).toBe(true);
    const refused = await register("owner");
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("claim_required");
    server!.setPublicUrl(null);
    expect((await register("owner")).status).toBe(201);
  });

  it("asks for an invite code once told to, and stops asking once told not to", async () => {
    await start();
    const { token } = (await (await register("owner")).json()) as { token: string };
    expect(server!.accessPolicy()).toBe("account_required");
    server!.setAccessPolicy("invite_only");
    expect((await serverInfo()).requiresInvite).toBe(true);
    const refused = await register("stranger");
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("invite_required");
    const { invite } = (await (
      await fetch(`${base}/api/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
      })
    ).json()) as { invite: { code: string } };
    expect((await register("friend", { inviteCode: invite.code })).status).toBe(201);
    server!.setAccessPolicy("account_required");
    expect((await serverInfo()).requiresInvite).toBe(false);
    expect((await register("anyone")).status).toBe(201);
  });
});
