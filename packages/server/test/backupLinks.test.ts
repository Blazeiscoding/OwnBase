import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type * as fsPromises from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { backupWorkspace, bytesToCopy, verifyBackup } from "../src/backups/backup.js";
import {
  BackupSchedule,
  backupFolderName,
  backupInChildProcess,
  previousBackupFolder,
} from "../src/backups/backupSchedule.js";
import type { WorkspaceServer } from "../src/server.js";
import { register, removeDir, request, startServer, tempDir, type Account } from "./harness.js";

const hooks = vi.hoisted(() => ({
  link: null as (() => void) | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof fsPromises>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      hooks.link?.();
      return actual.link(...args);
    },
  };
});

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const DAY = 24 * 3600_000;

let server: WorkspaceServer | undefined;
let root: string;
let dataDir: string;
let backups: string;
let base: string;
let owner: Account;

beforeEach(async () => {
  root = tempDir("backup-links");
  dataDir = join(root, "data");
  backups = join(root, "backups");
  mkdirSync(backups);
  ({ server, base } = await startServer({ dataDir, workspaceName: "Linked" }));
  owner = await register(base, "owner");
});

afterEach(async () => {
  hooks.link = null;
  await server?.stop();
  server = undefined;
  removeDir(root);
});

/** Posts an attachment of `bytes` and gives its id. */
async function upload(name: string, bytes: Buffer): Promise<string> {
  const general = server!.store.channels.byName("general")!.id;
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), name);
  const uploaded = await fetch(`${base}/api/channels/${general}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}` },
    body: form,
  });
  const { file } = (await uploaded.json()) as { file: { id: string } };
  await request(base, `/api/channels/${general}/messages`, {
    token: owner.token,
    body: { text: name, fileIds: [file.id] },
  });
  return file.id;
}

/** A backup folder in `backups`, named as the schedule names them, `days` after the first. */
const named = (days: number) => join(backups, backupFolderName(Date.UTC(2026, 0, 1) + days * DAY));

const inode = (backup: string, id: string) => statSync(join(backup, "files", id)).ino;

async function backUp(days: number) {
  const out = named(days);
  await backupWorkspace({ dataDir, out, linkFrom: await previousBackupFolder(out) });
  return out;
}

describe("backups beside earlier ones", () => {
  it("link unchanged attachments, copy new ones, and stay whole when the first is pruned", async () => {
    const kept = await upload("kept.bin", Buffer.alloc(4096, 1));
    const first = await backUp(0);
    const added = await upload("added.bin", Buffer.alloc(2048, 2));
    const second = await backUp(1);

    expect(inode(second, kept)).toBe(inode(first, kept));
    expect(statSync(join(second, "files", kept)).nlink).toBe(2);
    expect(statSync(join(second, "files", added)).nlink).toBe(1);
    // The database is always a fresh snapshot.
    expect(statSync(join(second, "workspace.db")).ino).not.toBe(
      statSync(join(first, "workspace.db")).ino,
    );

    rmSync(first, { recursive: true, force: true });
    await expect(verifyBackup(second)).resolves.toMatchObject({ files: expect.any(Array) });
    expect(readFileSync(join(second, "files", kept))).toEqual(Buffer.alloc(4096, 1));
    expect(statSync(join(second, "files", kept)).nlink).toBe(1);
  });

  it("copies afresh a file the earlier backup holds damaged", async () => {
    const id = await upload("kept.bin", Buffer.alloc(4096, 1));
    const first = await backUp(0);
    // Same size, other bytes: only its checksum can tell.
    writeFileSync(join(first, "files", id), Buffer.alloc(4096, 9));
    const second = await backUp(1);
    expect(inode(second, id)).not.toBe(inode(first, id));
    expect(readFileSync(join(second, "files", id))).toEqual(Buffer.alloc(4096, 1));
    await expect(verifyBackup(second)).resolves.toBeDefined();
  });

  it("copies everything when the disk makes no links", async () => {
    const id = await upload("kept.bin", Buffer.alloc(4096, 1));
    await upload("other.bin", Buffer.alloc(100, 3));
    const first = await backUp(0);
    let tries = 0;
    hooks.link = () => {
      tries++;
      throw Object.assign(new Error("cross-device link not permitted"), { code: "EXDEV" });
    };
    const second = await backUp(1);
    expect(tries).toBe(1);
    expect(inode(second, id)).not.toBe(inode(first, id));
    await expect(verifyBackup(second)).resolves.toBeDefined();
  });

  it("stops trying links after the first failure, whatever the error says", async () => {
    // FAT on Windows refuses a link with EISDIR, which names no missing link support.
    await upload("one.bin", Buffer.alloc(100, 1));
    await upload("two.bin", Buffer.alloc(100, 2));
    await upload("three.bin", Buffer.alloc(100, 3));
    await backUp(0);
    let tries = 0;
    hooks.link = () => {
      tries++;
      throw Object.assign(new Error("illegal operation on a directory"), { code: "EISDIR" });
    };
    const second = await backUp(1);
    expect(tries).toBe(1);
    await expect(verifyBackup(second)).resolves.toBeDefined();
  });

  it.skipIf(process.platform === "win32")(
    "copies, never links, when an earlier backup's files folder leads to the workspace's",
    async () => {
      const id = await upload("kept.bin", Buffer.alloc(4096, 1));
      const first = await backUp(0);
      // Its files folder swapped for a link to the live one, which holds the same files.
      renameSync(join(first, "files"), join(root, "moved-files"));
      symlinkSync(join(dataDir, "files"), join(first, "files"), "dir");
      let tries = 0;
      hooks.link = () => void tries++;
      const second = await backUp(1);
      expect(tries).toBe(0);
      expect(inode(second, id)).not.toBe(statSync(join(dataDir, "files", id)).ino);
      expect(statSync(join(dataDir, "files", id)).nlink).toBe(1);
      await expect(verifyBackup(second)).resolves.toBeDefined();
    },
  );

  it("links only from the newest earlier backup of the same name, never a hand-named one", async () => {
    await upload("kept.bin", Buffer.alloc(10, 1));
    const first = await backUp(0);
    const second = await backUp(2);
    expect(await previousBackupFolder(named(3))).toBe(second);
    expect(await previousBackupFolder(named(1))).toBe(first);
    expect(await previousBackupFolder(named(0))).toBeUndefined();
    expect(await previousBackupFolder(join(backups, "my-copy"))).toBeUndefined();
    expect(await previousBackupFolder(`${named(3)}.encrypted`)).toBeUndefined();
    // Another workspace's label in the same folder is not this one's.
    expect(
      await previousBackupFolder(join(backups, backupFolderName(Date.UTC(2026, 0, 9), "other"))),
    ).toBeUndefined();
  });

  it("never links from the workspace itself, even one restored with a manifest in it", async () => {
    const id = await upload("kept.bin", Buffer.alloc(4096, 1));
    const first = await backUp(0);
    await server!.stop();
    server = undefined;
    // A restore leaves the backup's manifest in the workspace folder.
    writeFileSync(join(dataDir, "manifest.json"), readFileSync(join(first, "manifest.json")));
    const out = join(root, "beside-the-workspace");
    await backupWorkspace({ dataDir, out, linkFrom: dataDir });
    expect(inode(out, id)).not.toBe(statSync(join(dataDir, "files", id)).ino);
    // Nor from a backup in another folder.
    const elsewhere = join(root, "elsewhere");
    await backupWorkspace({ dataDir, out: elsewhere, linkFrom: first });
    expect(inode(elsewhere, id)).not.toBe(inode(first, id));
  });

  it("links when the schedule takes it in a child process, as the server does", async () => {
    const id = await upload("kept.bin", Buffer.alloc(4096, 1));
    await server!.stop();
    server = undefined;
    const run = backupInChildProcess({ script: main, dataDir, execArgv: ["--import", "tsx"] });
    const signal = new AbortController().signal;
    await run(named(0), signal);
    await run(named(1), signal);
    expect(inode(named(1), id)).toBe(inode(named(0), id));
  }, 30_000);

  it("counts only what will be copied", async () => {
    const kept = await upload("kept.bin", Buffer.alloc(4096, 1));
    const first = await backUp(0);
    const sizes = new Map([
      [kept, 4096],
      ["NEWFILE", 500],
    ]);
    expect(await bytesToCopy(sizes, first)).toBe(500);
    expect(await bytesToCopy(sizes, undefined)).toBe(4596);
    expect(await bytesToCopy(new Map([[kept, 4097]]), first)).toBe(4097);
  });

  it("lists a file gone from the workspace as lost, never linking the earlier copy", async () => {
    const kept = await upload("kept.bin", Buffer.alloc(4096, 1));
    const gone = await upload("gone.bin", Buffer.alloc(2048, 2));
    const first = await backUp(0);
    await server!.stop();
    server = undefined;
    rmSync(join(dataDir, "files", gone));
    const second = await backUp(1);
    const manifest = await verifyBackup(second);
    expect(manifest.lost).toEqual([expect.objectContaining({ name: gone, foundBytes: null })]);
    expect(readdirSync(join(second, "files"))).toEqual([kept]);
    expect(inode(second, kept)).toBe(inode(first, kept));
    // Nor counted as copied: it will not be.
    const sizes = new Map([
      [kept, 4096],
      [gone, 2048],
      ["NEWFILE", 500],
    ]);
    writeFileSync(join(dataDir, "files", "NEWFILE"), Buffer.alloc(500));
    expect(await bytesToCopy(sizes, second, join(dataDir, "files"))).toBe(500);
  });

  it("counts everything when the backup folder makes no links", async () => {
    const kept = await upload("kept.bin", Buffer.alloc(4096, 1));
    const first = await backUp(0);
    hooks.link = () => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    };
    expect(await bytesToCopy(new Map([[kept, 4096]]), first)).toBe(4096);
    // The probe leaves nothing behind.
    expect(readdirSync(backups).filter((name) => name.includes("probe"))).toEqual([]);
  });
});

describe("a scheduled backup with too little room", () => {
  it("is skipped with a warning and tried again later, not started", async () => {
    await server!.stop();
    server = undefined;
    const log = { info: vi.fn(), error: vi.fn() };
    const run = vi.fn((out: string) => backupWorkspace({ dataDir, out }));
    const schedule = new BackupSchedule({
      dir: backups,
      everyMs: DAY,
      keep: 7,
      log,
      run,
      room: async () => ({ needed: 300 * 1024 * 1024, free: 100 * 1024 * 1024 }),
    });
    await schedule.runNow();
    const status = schedule.status();
    await schedule.stop();
    expect(run).not.toHaveBeenCalled();
    expect(status).toMatchObject({
      failures: 1,
      lastError:
        "Skipped: the backup needs about 300 MB free where backups go, and there is 100 MB.",
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ failures: 1 }),
      "scheduled backup skipped: not enough free space; it will be tried again",
    );
  });

  it("starts nothing when the server stops while room is being checked", async () => {
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => (answer = resolve));
    const log = { info: vi.fn(), error: vi.fn() };
    const run = vi.fn((out: string) => backupWorkspace({ dataDir, out }));
    const schedule = new BackupSchedule({
      dir: backups,
      everyMs: DAY,
      keep: 7,
      log,
      run,
      room: async () => {
        await asked;
        return { needed: 1, free: 2 };
      },
    });
    const running = schedule.runNow();
    const stopped = schedule.stop();
    answer();
    await Promise.all([running, stopped]);
    expect(run).not.toHaveBeenCalled();
    expect(schedule.status()).toMatchObject({ failures: 0, lastError: null });
  });

  it("goes ahead when there is room, or when the disk cannot say", async () => {
    await server!.stop();
    server = undefined;
    const log = { info: vi.fn(), error: vi.fn() };
    let room: { needed: number; free: number } | null = { needed: 10, free: 20 };
    const schedule = new BackupSchedule({
      dir: backups,
      everyMs: DAY,
      keep: 7,
      log,
      run: (out) => backupWorkspace({ dataDir, out }),
      room: async () => room,
    });
    await schedule.runNow();
    room = null;
    await schedule.runNow();
    await schedule.stop();
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledTimes(2);
  });
});

describe("a server with scheduled backups", () => {
  it("checks room for what it will copy, and links what it can", async () => {
    const id = await upload("kept.bin", Buffer.alloc(4096, 1));
    await server!.stop();
    ({ server, base } = await startServer({
      dataDir,
      scheduledBackups: { dir: backups, everyMs: DAY, keep: 7, firstDelayMs: DAY },
    }));
    // The second is named a second later, so it sits beside the first.
    await server.runBackup();
    await server.runBackup();
    expect(server.backupStatus()).toMatchObject({ failures: 0, lastError: null });
    const [first, second] = readdirSync(backups).filter((name) => name.startsWith("backup-"));
    expect(statSync(join(backups, second!, "files", id)).ino).toBe(
      statSync(join(backups, first!, "files", id)).ino,
    );
  });
});
