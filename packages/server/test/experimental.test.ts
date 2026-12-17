import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "@ownbase/protocol";
import { backupWorkspace, restoreWorkspace } from "../src/backups/backup.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Workspace settings → Experimental: features still being tried out, for the
 * owner, each off until turned on. Faster database writes changes how long
 * the open database waits for the disk, at once and at every start after.
 */
let server: WorkspaceServer | undefined;
let dataDir: string;
let base: string;
let owner: { token: string; id: string };
let admin: { token: string; id: string };

async function request(path: string, body?: unknown, method = "GET", auth = owner.token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function register(handle: string) {
  const made = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  const body = (await made.json()) as any;
  return { token: body.token as string, id: body.user.id as string };
}

async function start() {
  server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
}

/** SQLite's synchronous setting on the server's own connection: 2 is FULL, 1 NORMAL. */
const synchronous = () =>
  (server!.store.db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous;

const PATH = "/api/admin/workspace/experimental";

/** Which event log the server says its seqs count, as a connection is told. */
async function logId(): Promise<string> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
  try {
    return await new Promise((resolve, reject) => {
      ws.on("open", () =>
        ws.send(
          JSON.stringify({
            type: "hello",
            token: owner.token,
            lastSeq: null,
            protocolVersion: PROTOCOL_VERSION,
          }),
        ),
      );
      ws.on("message", (data) => {
        const frame = JSON.parse(String(data));
        if (frame.type === "ready") resolve(frame.logId);
      });
      ws.once("error", reject);
    });
  } finally {
    ws.terminate();
  }
}

async function restart() {
  await server!.stop();
  await start();
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-experimental-"));
  await start();
  owner = await register("owner");
  admin = await register("admin");
  server!.store.people.update(admin.id, { role: "admin" });
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("experimental features", () => {
  it("are all off, and the database waits for the disk on every commit", async () => {
    expect((await request(PATH)).body).toEqual({ settings: { fasterWrites: false } });
    expect(synchronous()).toBe(2);
  });

  it("are the owner's alone to see and change", async () => {
    const seen = await request(PATH, undefined, "GET", admin.token);
    expect(seen.status).toBe(403);
    expect(seen.body.error).toBe("owner_only");
    const changed = await request(PATH, { fasterWrites: true }, "PUT", admin.token);
    expect(changed.status).toBe(403);
    expect(synchronous()).toBe(2);
  });

  it("turn faster writes on and off at once, each change recorded", async () => {
    const on = await request(PATH, { fasterWrites: true }, "PUT");
    expect(on.body).toEqual({ settings: { fasterWrites: true } });
    expect(synchronous()).toBe(1);

    // The same choice again changes and records nothing.
    expect((await request(PATH, { fasterWrites: true }, "PUT")).body.settings.fasterWrites).toBe(
      true,
    );
    // Naming no feature leaves each as it is.
    expect((await request(PATH, {}, "PUT")).body).toEqual({ settings: { fasterWrites: true } });

    const off = await request(PATH, { fasterWrites: false }, "PUT");
    expect(off.body).toEqual({ settings: { fasterWrites: false } });
    expect(synchronous()).toBe(2);

    const recorded = server!.store.audit
      .list({ limit: 10 })
      .filter((entry) => entry.action === "workspace.experimental_changed");
    expect(recorded.map((entry) => [entry.actorId, entry.details])).toEqual([
      [owner.id, { fasterWrites: false }],
      [owner.id, { fasterWrites: true }],
    ]);
  });

  it("refuses a feature that is not a yes or a no", async () => {
    const refused = await request(PATH, { fasterWrites: "yes" }, "PUT");
    expect(refused.status).toBe(400);
    expect(synchronous()).toBe(2);
  });

  it("keep faster writes on through a restart", async () => {
    await request(PATH, { fasterWrites: true }, "PUT");
    await server!.stop();
    await start();
    expect(synchronous()).toBe(1);
    expect((await request(PATH)).body).toEqual({ settings: { fasterWrites: true } });
  });

  it("read a damaged setting as everything off", async () => {
    server!.store.settings.set("experimental", { fasterWrites: true });
    server!.store.db.prepare("UPDATE meta SET value = '{' WHERE key = 'experimental'").run();
    await server!.stop();
    await start();
    expect(synchronous()).toBe(2);
    expect((await request(PATH)).body).toEqual({ settings: { fasterWrites: false } });
  });
});

describe("the event log's id", () => {
  it("stays through a restart, which loses nothing", async () => {
    const before = await logId();
    expect(before).toMatch(/\S/);
    await restart();
    expect(await logId()).toBe(before);
  });

  it("is new at each start with faster writes, which may have lost commits a client heard", async () => {
    const before = await logId();
    await request(PATH, { fasterWrites: true }, "PUT");
    await restart();
    const after = await logId();
    expect(after).not.toBe(before);
    // A restart asks for the password again before settings change.
    await request("/api/auth/confirm", { password: "password123" }, "POST");
    // The last start's losses still count once the switch is off.
    expect((await request(PATH, { fasterWrites: false }, "PUT")).status).toBe(200);
    await restart();
    expect(await logId()).toBe(after);
  });

  it("is new once a backup is restored, whose seqs go on from where it was taken", async () => {
    const before = await logId();
    await server!.stop();
    const out = mkdtempSync(join(tmpdir(), "ownbase-log-id-"));
    let superseded: string | null = null;
    try {
      const backupDir = join(out, "backup");
      await backupWorkspace({ dataDir, out: backupDir });
      superseded = (await restoreWorkspace({ backupDir, dataDir })).supersededDir;
      await start();
      expect(await logId()).not.toBe(before);
    } finally {
      rmSync(out, { recursive: true, force: true });
      if (superseded) rmSync(superseded, { recursive: true, force: true });
    }
  });
});
