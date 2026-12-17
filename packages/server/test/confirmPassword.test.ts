import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endpoints, extensionRoutes, type EndpointSpec } from "@ownbase/protocol";
import type { ServerExtension } from "../src/extensions.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Changing the workspace asks an owner or admin for a recent sign-in or their
 * password again, so a session taken from them cannot do it.
 */
let server: WorkspaceServer | undefined;
let base: string;
type Account = { token: string; id: string };
let owner: Account;

/** The clock the server reads; the network keeps its own. */
let now = Date.UTC(2026, 11, 17, 12);
const minutesLater = (minutes: number) => {
  now += minutes * 60_000;
  vi.setSystemTime(now);
};

async function start(
  options: {
    rateLimits?: Record<string, { burst: number; perMinute: number }>;
    extensions?: ServerExtension[];
  } = {},
) {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
    ...options,
  });
  base = `http://127.0.0.1:${server.port}`;
  owner = await register("owner");
}

async function call(path: string, token: string | null, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any };
}

async function register(handle: string): Promise<Account> {
  const { data } = await call("/api/auth/register", null, {
    handle,
    displayName: handle,
    password: "password123",
  });
  return { token: data.token, id: data.user.id };
}
const signIn = async (handle: string, password = "password123") =>
  (await call("/api/auth/login", null, { handle, password })).data.token as string;
const confirm = (token: string, password = "password123") =>
  call("/api/auth/confirm", token, { password });
const rename = (token: string, name = "Rocket Team") =>
  call("/api/admin/workspace/name", token, { name }, "PUT");
const asked = { status: 403, data: { error: "confirm_required" } };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  vi.useRealTimers();
});

describe("changing the workspace", () => {
  it("asks ten minutes after signing in, and ten minutes after each password, used or not", async () => {
    await start();
    minutesLater(9);
    expect((await rename(owner.token)).status).toBe(200);
    // The change did not start the ten minutes again.
    minutesLater(1);
    const refused = await rename(owner.token, "Taken");
    expect(refused).toMatchObject(asked);
    expect(refused.data.message).toMatch(/sign in again/);
    // What it would change is not read first: nothing says the body was wrong.
    expect(await call("/api/admin/workspace/name", owner.token, {}, "PUT")).toMatchObject(asked);
    expect((await call("/api/server-info", null, undefined, "GET")).data.workspaceName).toBe(
      "Rocket Team",
    );

    expect((await confirm(owner.token)).status).toBe(200);
    expect((await rename(owner.token, "Second")).status).toBe(200);
    minutesLater(10);
    expect(await rename(owner.token)).toMatchObject(asked);
  });

  it("is let through for the session that gave the password, not the account's others", async () => {
    await start();
    const other = await signIn("owner");
    minutesLater(11);
    await confirm(owner.token);
    expect((await rename(owner.token)).status).toBe(200);
    expect(await rename(other)).toMatchObject(asked);
    // Signing in again is as good as the password.
    expect((await rename(await signIn("owner"))).status).toBe(200);
  });

  it("is asked again after the password changes, which the proof was of", async () => {
    await start();
    await call("/api/auth/password", owner.token, {
      currentPassword: "password123",
      newPassword: "password456",
    });
    expect(await rename(owner.token)).toMatchObject(asked);
    expect((await confirm(owner.token, "password456")).status).toBe(200);
    expect((await rename(owner.token)).status).toBe(200);
  });

  it("refuses a wrong password, and rations the tries of each session by itself", async () => {
    await start({ rateLimits: { authBySession: { burst: 2, perMinute: 1 } } });
    const other = await signIn("owner");
    minutesLater(11);
    expect(await confirm(owner.token, "not-this-one")).toMatchObject({
      status: 403,
      data: { error: "invalid_credentials" },
    });
    expect(await rename(owner.token)).toMatchObject(asked);
    await confirm(owner.token, "nor-this-one");
    expect((await confirm(owner.token)).status).toBe(429);
    // Changing the password guesses at the same one, so it is no way round.
    const change = { currentPassword: "password123", newPassword: "password456" };
    expect((await call("/api/auth/password", owner.token, change)).status).toBe(429);
    // The person's other device is not held up, and a right password starts it afresh.
    for (const [password, status] of [
      ["wrong-one", 403],
      ["password123", 200],
      ["wrong-one", 403],
      ["wrong-one", 403],
      ["password123", 429],
    ] as const)
      expect((await confirm(other, password)).status).toBe(status);
  });

  it("asks about a person's role and access, not whether they may invite", async () => {
    await start();
    const member = await register("maya");
    minutesLater(11);
    const change = (body: object) =>
      call(`/api/admin/users/${member.id}`, owner.token, body, "PATCH");
    expect((await change({ canInvite: true })).status).toBe(200);
    expect(await change({ role: "admin" })).toMatchObject(asked);
    expect(await change({ canInvite: true, deactivated: true })).toMatchObject(asked);
    // Everyday moderation is not held up.
    expect(
      (await call(`/api/admin/users/${member.id}/timeout`, owner.token, { seconds: 3600 }, "PUT"))
        .status,
    ).toBe(200);
    // Someone who may not make the change at all is told so, not asked.
    expect((await rename(member.token)).data.error).toBe("admin_only");
  });

  it("asks before deactivating someone from a report, not before removing their message", async () => {
    await start();
    const member = await register("maya");
    const sam = await register("sam");
    const general = server!.store.channels.byName("general")!.id;
    const reported = async (text: string) => {
      const sent = await call(`/api/channels/${general}/messages`, member.token, { text });
      const id = sent.data.message.id as string;
      const report = await call(`/api/messages/${id}/report`, sam.token, { reason: "spam" });
      expect(report.status).toBe(200);
      return id;
    };
    const resolve = (id: string, action: string) =>
      call(`/api/admin/reports/${id}/resolve`, owner.token, { action });
    const first = await reported("buy now");
    const second = await reported("buy now, again");
    minutesLater(11);
    expect((await resolve(first, "remove")).status).toBe(200);
    expect(await resolve(second, "deactivate")).toMatchObject(asked);
    expect(server!.store.people.get(member.id)!.deactivated).toBe(false);
    await confirm(owner.token);
    expect((await resolve(second, "deactivate")).status).toBe(200);
    expect(server!.store.people.get(member.id)!.deactivated).toBe(true);
  });
});

it("sends an admin who may not use a password to sign in again, and still takes the owner's", async () => {
  let required = false;
  await start({
    extensions: [{ name: "signer", requiresSingleSignOn: () => required }],
  });
  const admin = await register("maya");
  await call(`/api/admin/users/${admin.id}`, owner.token, { role: "admin" }, "PATCH");
  required = true;
  minutesLater(11);
  expect(await confirm(admin.token)).toMatchObject({
    status: 403,
    data: { error: "sso_required" },
  });
  expect(await rename(admin.token)).toMatchObject(asked);
  expect((await confirm(owner.token)).status).toBe(200);
});

/**
 * A new change for admins has to say whether it asks. Those that do not are
 * everyday moderation, or take something away that a thief would want kept.
 */
it("has every change only admins may make say whether it asks", () => {
  const changes = Object.entries<Omit<EndpointSpec, "path">>({
    ...endpoints,
    ...extensionRoutes,
  }).filter(([, e]) => (e.access === "admin" || e.access === "owner") && e.method !== "GET");
  const unsaid = changes.filter(([, e]) => e.confirm === undefined).map(([name]) => name);
  expect(unsaid).toEqual([]);
  expect(changes.filter(([, e]) => e.confirm === false).map(([name]) => name)).toEqual([
    "confirmPassword",
    "createUserGroup",
    "updateUserGroup",
    "deleteUserGroup",
    "stopSharedChannel",
    "timeOutUser",
    "resolveReport",
    "retrySubscription",
  ]);
});
