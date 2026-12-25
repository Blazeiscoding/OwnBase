import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupWorkspace, verifyBackup, type BackupManifest } from "../src/backups/backup.js";
import {
  backupFolderName,
  backupFolderTime,
  backupInChildProcess,
  backupRetryDelay,
  listScheduledBackups,
  pruneBackups,
} from "../src/backups/backupSchedule.js";
import type { ServerOptions, WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { removeDir, startServer, tempDir } from "./harness.js";

let server: WorkspaceServer | undefined;
let root: string;
let dataDir: string;
let backupDir: string;
let base: string;
let token: string;

const HOUR = 3600_000;
const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

async function start(extra: Partial<ServerOptions> = {}) {
  ({ server, base } = await startServer({
    dataDir,
    workspaceName: "Backed Up",
    rateLimits: {},
    ...extra,
  }));
}

const api = (path: string, method = "GET", body?: unknown) =>
  harness.request(base, path, { body, method, token });

async function register() {
  token = "";
  token = (
    await api("/api/auth/register", "POST", {
      handle: "owner",
      displayName: "Owner",
      password: "password123",
    })
  ).body.token;
}

/** A message with a file, and where the file's bytes are kept. */
async function attachedMessage() {
  const channelId = server!.store.channels.byName("general")!.id;
  const form = new FormData();
  form.append("file", new Blob(["kept until the copy is done"]), "notes.txt");
  const uploaded = await fetch(`${base}/api/channels/${channelId}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  const { file } = (await uploaded.json()) as { file: { id: string } };
  const { body } = await api(`/api/channels/${channelId}/messages`, "POST", {
    text: "with a file",
    fileIds: [file.id],
  });
  return { messageId: body.message.id as string, path: join(dataDir, "files", file.id) };
}

const schedule = (extra: Partial<NonNullable<ServerOptions["scheduledBackups"]>> = {}) => ({
  scheduledBackups: { dir: backupDir, everyMs: 24 * HOUR, keep: 7, ...extra },
});

/** A promise and the function that settles it, for holding a backup open. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

beforeEach(() => {
  root = tempDir("scheduled-backups");
  dataDir = join(root, "data");
  backupDir = join(root, "backups");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.stop();
  server = undefined;
  token = "";
  removeDir(root);
});

describe("backup folder names", () => {
  it("are sortable, legal on Windows, and read back to the second they were taken", () => {
    const at = Date.UTC(2026, 9, 25, 3, 4, 5, 678);
    expect(backupFolderName(at)).toBe("backup-2026-10-25T03-04-05Z");
    expect(backupFolderTime("backup-2026-10-25T03-04-05Z")).toBe(Date.UTC(2026, 9, 25, 3, 4, 5));
  });

  it("carry the workspace's name in the desktop app, which reads its older names too", () => {
    const at = Date.UTC(2026, 9, 25, 3, 4, 5);
    expect(backupFolderName(at, "rocket-team")).toBe("rocket-team-2026-10-25T03-04-05Z");
    for (const name of [
      "rocket-team-2026-10-25T03-04-05Z",
      // As desktop versions before the shared rule named them.
      "rocket-team-2026-10-25T03-04-05",
      "backup-2026-10-25T03-04-05Z",
    ])
      expect(backupFolderTime(name, null), name).toBe(at);
    for (const name of [
      "rocket-team-2026-02-30T03-04-05",
      "Rocket-2026-10-25T03-04-05",
      "rocket-team-2026-10-25T03-04-05Zz",
    ])
      expect(backupFolderTime(name, null), name).toBeNull();
  });
});

describe("the wait after a failed backup", () => {
  it("is an hour, doubling after each failure in a row, never past a day or the interval", () => {
    const DAY = 24 * HOUR;
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => backupRetryDelay(n, 7 * DAY) / HOUR)).toEqual([
      1, 2, 4, 8, 16, 24, 24,
    ]);
    expect(backupRetryDelay(3, 3 * HOUR)).toBe(3 * HOUR);
    expect(backupRetryDelay(1, 10 * 60_000)).toBe(10 * 60_000);
  });
});

describe("pruning past what is kept", () => {
  const named = (...names: string[]) => names.map((name, i) => ({ name, at: i }));

  it("keeps the fresh one, counts only recoverable copies, and removes everything past keep", async () => {
    const removed: string[] = [];
    const gone = await pruneBackups({
      // Oldest first, as listed; "f" was just made though its time is not the newest.
      backups: named("a", "b", "bad", "c", "f", "d"),
      fresh: "f",
      keep: 3,
      recoverable: async ({ name }) => {
        if (name === "bad") throw new Error("damaged");
        return name !== "d";
      },
      remove: async ({ name }) => void removed.push(name),
    });
    // f counts one, d fails, c two, bad fails, b three; a goes.
    expect(gone.map((b) => b.name)).toEqual(["a"]);
    expect(removed).toEqual(["a"]);
  });

  it("keeps a good copy of a lost file past keep, not a newer one that no longer opens", async () => {
    const removed: string[] = [];
    const gone = await pruneBackups({
      backups: named("good", "unreadable", "f"),
      fresh: "f",
      keep: 1,
      recoverable: async ({ name }) => name !== "unreadable",
      remove: async ({ name }) => void removed.push(name),
      lost: ["X"],
      // Both manifests list X; only one backup's database opens.
      holds: async () => ["X"],
    });
    expect(gone.map((b) => b.name)).toEqual(["unreadable"]);
    expect(removed).toEqual(["unreadable"]);
  });
});

describe("scheduled backups", () => {
  it("takes a verified backup when one is due, then waits the interval", async () => {
    await start(schedule({ firstDelayMs: 0 }));
    // Finished, not only written: the success is noted before the old backups
    // are pruned and the next one is set, which a busy disk can draw out.
    await vi.waitFor(
      () =>
        expect(server!.backupStatus()).toMatchObject({
          lastSuccessAt: expect.any(Number),
          running: false,
        }),
      { timeout: 15_000 },
    );
    const status = server!.backupStatus()!;
    const [taken] = await listScheduledBackups(backupDir);
    expect(taken!.at).toBe(status.lastSuccessAt! - (status.lastSuccessAt! % 1000));
    const manifest = await verifyBackup(join(backupDir, taken!.name));
    expect(manifest.workspaceName).toBe("Backed Up");
    expect(status).toMatchObject({ failures: 0, lastError: null, running: false });
    expect(status.nextAt).toBe(status.lastSuccessAt! + 24 * HOUR);
  });

  it("counts from the newest backup already there, so a restart does not take another", async () => {
    mkdirSync(join(backupDir, backupFolderName(Date.now() - HOUR)), { recursive: true });
    const run = vi.fn();
    await start(schedule({ firstDelayMs: 0, run }));
    const status = server!.backupStatus()!;
    const newest = (await listScheduledBackups(backupDir)).at(-1)!.at;
    expect(status.lastSuccessAt).toBe(newest);
    expect(status.nextAt).toBe(newest + 24 * HOUR);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(run).not.toHaveBeenCalled();
  });

  /** Real backups of the running workspace, named as taken `days` ago. */
  async function earlier(...days: number[]) {
    const names = days.map((d) => backupFolderName(Date.now() - d * 24 * HOUR));
    for (const name of names) await backupWorkspace({ dataDir, out: join(backupDir, name) });
    return names;
  }

  it("keeps the backup just made when the clock has gone back", async () => {
    await start(schedule({ keep: 1, firstDelayMs: HOUR }));
    const [ahead] = await earlier(-30);
    await server!.runBackup();
    const left = readdirSync(backupDir);
    expect(left).toHaveLength(1);
    expect(left[0]).not.toBe(ahead);
    await expect(verifyBackup(join(backupDir, left[0]!))).resolves.toBeDefined();
  });

  it("records a failure, keeps every earlier backup, and tries again within the hour", async () => {
    const kept = backupFolderName(Date.now() - 48 * HOUR);
    mkdirSync(join(backupDir, kept), { recursive: true });
    const run = vi.fn().mockRejectedValueOnce(new Error("disk full"));
    await start(schedule({ keep: 1, run }));
    const before = Date.now();
    await server!.runBackup();
    const status = server!.backupStatus()!;
    expect(status).toMatchObject({ failures: 1, lastError: "disk full", running: false });
    expect(status.nextAt).toBeGreaterThanOrEqual(before + HOUR);
    expect(status.nextAt).toBeLessThanOrEqual(Date.now() + HOUR);
    expect(readdirSync(backupDir)).toEqual([kept]);
  });

  it("never runs two at once", async () => {
    const held = gate();
    const run = vi.fn(async () => {
      await held.opened;
      return {} as BackupManifest;
    });
    await start(schedule({ run, keep: 1 }));
    const first = server!.runBackup();
    const second = server!.runBackup();
    expect(server!.backupStatus()!.running).toBe(true);
    held.open();
    await Promise.all([first, second]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("removes no attachment while one is copied, and removes it once the copy ends", async () => {
    const held = gate();
    const copying = gate();
    await start(
      schedule({
        keep: 1,
        run: async () => {
          copying.open();
          await held.opened;
          return {} as BackupManifest;
        },
      }),
    );
    await register();
    const item = await attachedMessage();
    const running = server!.runBackup();
    await copying.opened;
    expect((await api(`/api/messages/${item.messageId}`, "DELETE")).status).toBe(200);
    await server!.flushFileDeletions();
    expect(existsSync(item.path)).toBe(true);
    expect(server!.store.files.pendingDeletions()).toHaveLength(1);
    held.open();
    await running;
    await vi.waitFor(() => {
      expect(existsSync(item.path)).toBe(false);
      expect(server!.store.files.pendingDeletions()).toEqual([]);
    });
  });

  it("stops a running backup when the server stops, without counting it as failed", async () => {
    const aborted = vi.fn();
    const started = vi.fn();
    await start(
      schedule({
        run: (_out, signal) =>
          new Promise((_resolve, reject) => {
            started();
            signal.addEventListener("abort", () => {
              aborted();
              reject(new Error("killed"));
            });
          }),
      }),
    );
    void server!.runBackup();
    // Free space is checked first, so the copy starts a moment later.
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    const status = server!.backupStatus;
    await server!.stop();
    server = undefined;
    expect(aborted).toHaveBeenCalledOnce();
    expect(status()).toMatchObject({ failures: 0, lastError: null, nextAt: null });
  });

  it("takes none in an isolated copy, which would prune the original's", async () => {
    await start({ ...schedule({ firstDelayMs: 0 }), isolated: true });
    expect(server!.backupStatus()).toBeNull();
  });
});

describe("a backup in a child process", () => {
  const run = () => backupInChildProcess({ script: main, dataDir, execArgv: ["--import", "tsx"] });

  it("copies a running workspace without holding its event loop", async () => {
    await start();
    await register();
    await attachedMessage();
    const out = join(backupDir, backupFolderName(Date.now()));
    const manifest = await run()(out, new AbortController().signal);
    expect(manifest.files).toHaveLength(1);
    expect((await verifyBackup(out)).counts.messages).toBe(manifest.counts.messages);
  }, 30_000);
});
