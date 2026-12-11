import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Writable } from "node:stream";
import type { Invite } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import * as auth from "../src/auth.js";

let server: WorkspaceServer;
let base: string;
let owner: { token: string; id: string };
let member: { token: string; id: string };
let logLines: string[];

async function call<T = any>(path: string, token: string | null, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json().catch(() => null)) as T };
}

async function register(handle: string, inviteCode?: string) {
  return call<{ token: string; user: { id: string }; error?: string }>(
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle, password: "password123", ...(inviteCode ? { inviteCode } : {}) },
  );
}

async function invite(token: string, body: Record<string, unknown> = { expiresInHours: 24 }) {
  return (await call<{ invite: Invite }>("/api/invites", token, "POST", body)).data.invite;
}

beforeEach(async () => {
  logLines = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      logLines.push(String(chunk));
      done();
    },
  });
  // Invite-only, so a refused code is what actually keeps someone out.
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    accessPolicy: "invite_only",
    rateLimits: false,
    logger: { stream },
  });
  base = `http://127.0.0.1:${server.port}`;
  const first = await register("owner");
  owner = { token: first.data.token, id: first.data.user.id };
  const joined = await register("member", (await invite(owner.token)).code);
  member = { token: joined.data.token, id: joined.data.user.id };
  // Most of this file is about codes a member made, so this member may make them.
  await allowInviting(member.id, true);
});

async function allowInviting(id: string, canInvite: boolean) {
  const res = await call(`/api/admin/users/${id}`, owner.token, "PATCH", { canInvite });
  expect(res.status).toBe(200);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await server.stop();
});

describe("the invites someone can see", () => {
  it("are only their own, for a member", async () => {
    // A code is what lets a stranger in, so one member is never shown another's.
    const ownersCode = (await invite(owner.token)).code;
    const theirs = await invite(member.token);
    const listed = (await call<{ invites: Invite[] }>("/api/invites", member.token)).data.invites;
    expect(listed.map((i) => i.code)).toEqual([theirs.code]);
    expect(listed.map((i) => i.code)).not.toContain(ownersCode);
  });
});

describe("revoking an invite", () => {
  it("stops it letting anyone in", async () => {
    const leaked = await invite(owner.token);
    const revoked = await call<{ invite: Invite }>(
      `/api/invites/${leaked.code}`,
      owner.token,
      "DELETE",
    );
    expect(revoked.status).toBe(200);
    expect(revoked.data.invite.status).toBe("revoked");
    expect(revoked.data.invite.revokedAt).toBeTypeOf("number");

    const refused = await register("stranger", leaked.code);
    expect(refused.status).toBe(403);
    expect(refused.data.error).toBe("invite_required");
  });

  it("refuses it before hashing the password, so a junk registration costs nothing", async () => {
    const leaked = await invite(owner.token);
    await call(`/api/invites/${leaked.code}`, owner.token, "DELETE");
    const hashing = vi.spyOn(auth, "hashPassword");
    for (const code of [leaked.code, "NOSUCHCODE", undefined]) {
      const refused = await register("stranger", code);
      expect(refused).toMatchObject({ status: 403, data: { error: "invite_required" } });
    }
    expect(hashing).not.toHaveBeenCalled();
  });

  it("is not something one member can do to another's, and does not confirm it exists", async () => {
    const ownersCode = (await invite(owner.token)).code;
    const refused = await call(`/api/invites/${ownersCode}`, member.token, "DELETE");
    // The same answer as for a code that was never issued.
    expect(refused).toEqual(await call("/api/invites/NOSUCHCODE", member.token, "DELETE"));
    expect(refused.status).toBe(404);
    // And the invite still works.
    expect((await register("welcome", ownersCode)).status).toBe(201);
  });

  it("does not write the code to the request log", async () => {
    const leaked = await invite(owner.token);
    await call(`/api/invites/${leaked.code}`, owner.token, "DELETE");
    await new Promise((r) => setTimeout(r, 100));
    const log = logLines.join("");
    expect(log).toContain("/api/invites/REDACTED");
    expect(log).not.toContain(leaked.code);
  });
});

describe("an invite whose creator has been deactivated", () => {
  async function setDeactivated(id: string, deactivated: boolean) {
    const res = await call(`/api/admin/users/${id}`, owner.token, "PATCH", { deactivated });
    expect(res.status).toBe(200);
  }

  it("stops working, since nobody still here vouches for it", async () => {
    const left = await invite(member.token);
    await setDeactivated(member.id, true);
    expect((await register("stranger", left.code)).status).toBe(403);
    const listed = (await call<{ invites: Invite[] }>("/api/invites", owner.token)).data.invites;
    expect(listed.find((i) => i.code === left.code)!.status).toBe("creator_deactivated");
  });
});

describe("permission to create invite codes", () => {
  it("is something a new member does not have until an administrator gives it", async () => {
    const joined = await register("newcomer", (await invite(owner.token)).code);
    const newcomer = joined.data.token;
    const me = await call<{ user: { canInvite: boolean } }>("/api/me", newcomer);
    expect(me.data.user.canInvite).toBe(false);

    const refused = await call<{ error: string }>("/api/invites", newcomer, "POST", {
      expiresInHours: 24,
    });
    expect(refused.status).toBe(403);
    expect(refused.data.error).toBe("invite_permission_required");
  });

  it("stops a member's codes working when it is taken away, and starts them again when it is back", async () => {
    const theirs = await invite(member.token);
    await allowInviting(member.id, false);

    expect((await register("too-late", theirs.code)).status).toBe(403);
    const listed = (await call<{ invites: Invite[] }>("/api/invites", owner.token)).data.invites;
    expect(listed.find((i) => i.code === theirs.code)!.status).toBe("creator_not_permitted");
    // And no new ones.
    expect((await call("/api/invites", member.token, "POST", { expiresInHours: 1 })).status).toBe(
      403,
    );

    await allowInviting(member.id, true);
    expect((await register("on-time", theirs.code)).status).toBe(201);
  });

  it("is given by administrators only", async () => {
    const joined = await register("peer", (await invite(owner.token)).code);
    const res = await call(`/api/admin/users/${joined.data.user.id}`, member.token, "PATCH", {
      canInvite: true,
    });
    expect(res.status).toBe(403);
  });

  it("goes with the admin role when someone is made a member again", async () => {
    const joined = await register("former-admin", (await invite(owner.token)).code);
    const id = joined.data.user.id;
    await call(`/api/admin/users/${id}`, owner.token, "PATCH", { role: "admin" });
    const made = await invite(joined.data.token);
    await call(`/api/admin/users/${id}`, owner.token, "PATCH", { role: "member" });
    // Being an admin was the permission, so their codes stop with it.
    expect((await register("after-demotion", made.code)).status).toBe(403);
  });
});
