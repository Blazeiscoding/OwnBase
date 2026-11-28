import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type Message, type ServerToClient } from "@ownbase/protocol";
import { openDb, openDbAtVersion, SCHEMA_VERSION } from "../src/db.js";
import type { ExtensionContext, ServerExtension } from "../src/extensions.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import { Store } from "../src/store.js";

/**
 * Onboarding for new members (K26): the welcome message the workspace sends
 * each one, once, from its own account, and whether an account is done with
 * Getting started, kept on the server so every device agrees.
 */
let server: WorkspaceServer | undefined;
let base: string;
const dirs: string[] = [];
const sockets: WebSocket[] = [];
let context: ExtensionContext | undefined;

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.stop();
  server = undefined;
  context = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A server with an extension standing in for SCIM, which makes members its own way. */
async function start() {
  const dataDir = mkdtempSync(join(tmpdir(), "ownbase-welcome-"));
  dirs.push(dataDir);
  const provisioner: ServerExtension = {
    name: "provisioner",
    register: (given) => void (context = given),
  };
  server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
    workspaceName: "Rocket Team",
    extensions: [provisioner],
  });
  base = `http://127.0.0.1:${server.port}`;
  const owner = await register("maya");
  return { owner };
}

async function request(path: string, token: string | null, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function register(handle: string, extra: Record<string, unknown> = {}) {
  const made = await request("/api/auth/register", null, {
    handle,
    displayName: handle,
    password: "password123",
    ...extra,
  });
  expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
  return { token: made.body.token as string, id: made.body.user.id as string };
}

const setWelcome = (token: string, enabled: boolean, text: string) =>
  request("/api/admin/workspace/welcome", token, { enabled, text }, "PUT");

/** Messages sent by the workspace's account to `userId`, oldest first. */
function welcomesFor(userId: string): Message[] {
  const store = server!.store;
  const sender = store.settings.get("welcomeSender");
  if (!sender) return [];
  return store.channels
    .visibleTo(userId)
    .filter((c) => c.type === "dm" && c.memberIds?.includes(sender))
    .flatMap((c) => store.messages.list({ channelId: c.id, limit: 50 }))
    .filter((m) => m.userId === sender);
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
const ready = (frames: ServerToClient[]) => frames.find((f) => f.type === "ready") as any;

describe("the welcome message", () => {
  it("is off and empty until an owner or admin writes it, and only they can", async () => {
    const { owner } = await start();
    expect(
      (await request("/api/admin/workspace/welcome", owner.token, undefined, "GET")).body,
    ).toEqual({ welcome: { enabled: false, text: "" } });
    const sam = await register("sam");
    expect(welcomesFor(sam.id)).toEqual([]);

    expect(
      (await request("/api/admin/workspace/welcome", sam.token, undefined, "GET")).status,
    ).toBe(403);
    expect((await setWelcome(sam.token, true, "Hi")).status).toBe(403);
    // Turned on, it needs words; turned off, its words are kept.
    expect((await setWelcome(owner.token, true, "   ")).body).toMatchObject({
      error: "welcome_empty",
    });
    expect((await setWelcome(owner.token, false, " Draft ")).body).toEqual({
      welcome: { enabled: false, text: "Draft" },
    });
    expect(
      (await request("/api/admin/workspace/welcome", owner.token, undefined, "GET")).body,
    ).toEqual({ welcome: { enabled: false, text: "Draft" } });
    const audit = server!.store.audit.after(null, 50).map((entry) => entry.action);
    expect(audit).toContain("workspace.welcome_changed");
  });

  it("goes once to each new member, from the workspace, with its channels linked", async () => {
    const { owner } = await start();
    expect(
      (
        await setWelcome(
          owner.token,
          true,
          "Welcome to *Rocket*! Say hi in #general, not #nowhere.",
        )
      ).status,
    ).toBe(200);
    const jordan = await register("jordan");
    const general = server!.store.channels.byName("general")!.id;
    const sent = welcomesFor(jordan.id);
    expect(sent.map((m) => m.text)).toEqual([
      `Welcome to *Rocket*! Say hi in <#${general}>, not #nowhere.`,
    ]);
    const sender = server!.store.people.get(sent[0]!.userId)!;
    expect(sender).toMatchObject({ displayName: "Rocket Team", isBot: true, role: "member" });
    // Nobody signs in as it.
    expect(
      (await request("/api/auth/login", null, { handle: sender.handle, password: "" })).status,
    ).not.toBe(200);
    // Jordan sees the conversation as it opens.
    const frames = await connect(jordan.token);
    expect(ready(frames).channels.some((c: { id: string }) => c.id === sent[0]!.channelId)).toBe(
      true,
    );

    // Signing in again sends nothing more, and those here before it get none.
    await request("/api/auth/login", null, { handle: "jordan", password: "password123" });
    await request("/api/auth/login", null, { handle: "maya", password: "password123" });
    expect(welcomesFor(jordan.id)).toHaveLength(1);
    expect(welcomesFor(owner.id)).toEqual([]);

    // The next member gets theirs from the same account, named as the workspace is now.
    await request("/api/admin/workspace/name", owner.token, { name: "Rocket Crew" }, "PUT");
    const priya = await register("priya");
    const theirs = welcomesFor(priya.id);
    expect(theirs).toHaveLength(1);
    expect(theirs[0]!.userId).toBe(sender.id);
    expect(server!.store.people.get(sender.id)!.displayName).toBe("Rocket Crew");
  });

  it("is not sent to guests, but is to a guest who makes an account", async () => {
    const { owner } = await start();
    await setWelcome(owner.token, true, "Welcome!");
    await request(
      "/api/admin/workspace/access-policy",
      owner.token,
      { accessPolicy: "guest_allowed" },
      "PUT",
    );
    const guest = await request("/api/auth/guest", null, { displayName: "Visitor" });
    expect(guest.status, JSON.stringify(guest.body)).toBeLessThan(300);
    expect(welcomesFor(guest.body.user.id)).toEqual([]);

    const made = await request("/api/auth/guest/account", guest.body.token, {
      handle: "visitor",
      password: "password123",
    });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    expect(welcomesFor(guest.body.user.id).map((m) => m.text)).toEqual(["Welcome!"]);
  });

  it("waits for an account made by provisioning to sign in for the first time", async () => {
    const { owner } = await start();
    await setWelcome(owner.token, true, "Welcome aboard.");
    const made = await context!.users.create({ handle: "alex", displayName: "Alex" });
    expect(welcomesFor(made.id)).toEqual([]);

    const device = { headers: { "user-agent": "test" } } as unknown as Parameters<
      ExtensionContext["startSession"]
    >[1];
    context!.startSession(made.id, device);
    expect(welcomesFor(made.id).map((m) => m.text)).toEqual(["Welcome aboard."]);
    context!.startSession(made.id, device);
    expect(welcomesFor(made.id)).toHaveLength(1);
  });

  it("is not sent to a member made while it was off, who signs in once it is on", async () => {
    const { owner } = await start();
    const sam = await register("sam");
    await setWelcome(owner.token, true, "Welcome!");
    await request("/api/auth/login", null, { handle: "sam", password: "password123" });
    expect(welcomesFor(sam.id)).toEqual([]);
  });
});

describe("getting started, kept for every device", () => {
  it("starts unfinished for a new account, and every device hears when it is done", async () => {
    const { owner } = await start();
    const jordan = await register("jordan");
    const phone = await connect(jordan.token);
    expect(ready(phone).gettingStartedDone).toBe(false);

    expect(
      (await request("/api/me/getting-started", jordan.token, { done: true }, "PUT")).body,
    ).toEqual({ done: true });
    await expect
      .poll(() =>
        phone.some(
          (f) => f.type === "ephemeral" && f.event.type === "gettingStarted" && f.event.done,
        ),
      )
      .toBe(true);
    expect(ready(await connect(jordan.token)).gettingStartedDone).toBe(true);
    // Only their own: the owner's stays as it was.
    expect(ready(await connect(owner.token)).gettingStartedDone).toBe(false);

    // Undo brings it back.
    await request("/api/me/getting-started", jordan.token, { done: false }, "PUT");
    expect(ready(await connect(jordan.token)).gettingStartedDone).toBe(false);
  });

  it("counts everyone already there as done when a workspace upgrades", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-welcome-upgrade-"));
    dirs.push(dir);
    const path = join(dir, "workspace.db");
    // The last schema before Getting started, wherever later migrations put
    // it, with a member written as that server wrote one: today's store reads
    // columns it lacks.
    let before = SCHEMA_VERSION;
    for (; before > 0; before--) {
      const db = openDbAtVersion(":memory:", before);
      const columns = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
      db.close();
      if (!columns.some((c) => c.name === "getting_started_done")) break;
    }
    const old = openDbAtVersion(path, before);
    const member = { id: "U_SAM" };
    old
      .prepare(
        `INSERT INTO users (id, handle, display_name, password_hash, salt, role, created_at)
         VALUES (?, 'sam', 'Sam', 'unused', 'unused', 'member', 0)`,
      )
      .run(member.id);
    old.close();
    const upgraded = openDb(path);
    try {
      const store = new Store(upgraded);
      expect(store.people.gettingStartedDone(member.id)).toBe(true);
      expect(store.people.takeWelcome(member.id)).toBe(false);
    } finally {
      upgraded.close();
    }
  });
});
