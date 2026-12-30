import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupWorkspace, restoreWorkspace, verifyBackup } from "../src/backups/backup.js";
import { holdWorkspace } from "../src/core/ownership.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * Backups and restores handle several attachments at a time. Whatever order
 * they finish in, and wherever one fails, the outcome has to be what handling
 * them one at a time gave: the same manifest, or nothing at all.
 */
const hooks = vi.hoisted(() => ({
  /** Runs before a file is copied, and may hold the copy up or fail it. */
  copy: null as ((name: string, from: string, to: string) => Promise<void> | void) | null,
  link: null as (() => void) | null,
  /** Copies under way now, the most there have been at once, and those started and ended. */
  running: 0,
  most: 0,
  started: [] as string[],
  ended: [] as string[],
  failed: 0,
  /** How many copies were under way each time an unfinished folder was removed. */
  removedWhile: [] as number[],
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof fsPromises>();
  return {
    ...actual,
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      const [from, to] = [String(args[0]), String(args[1])];
      hooks.started.push(basename(from));
      hooks.most = Math.max(hooks.most, ++hooks.running);
      try {
        await hooks.copy?.(basename(from), from, to);
        await actual.copyFile(...args);
      } catch (error) {
        hooks.failed++;
        throw error;
      } finally {
        hooks.running--;
        hooks.ended.push(basename(from));
      }
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (/[.]ownbase-backup-[^/\\]+$|[.]restoring-/.test(String(args[0])))
        hooks.removedWhile.push(hooks.running);
      return actual.rm(...args);
    },
    link: async (...args: Parameters<typeof actual.link>) => {
      hooks.link?.();
      return actual.link(...args);
    },
  };
});

const COUNT = 24;
let root: string;
let dataDir: string;
/** Every attachment's id, in the order the manifest lists them. */
let ids: string[];

/** For what happens within milliseconds, unless the computer is very busy. */
const SOON = { interval: 1, timeout: 20_000 };
const bytesOf = (index: number) => Buffer.alloc(100 + index * 37, index + 1);
/** Lets everything else that is ready go first, many times over. */
const giveWay = async () => {
  for (let turn = 0; turn < 100; turn++) await new Promise(setImmediate);
};
/** Holds the first copy until later ones have ended, so they never end in the manifest's order. */
const firstEndsLate = async (name: string) => {
  if (name === ids[0]) await vi.waitFor(() => expect(hooks.ended.length).toBeGreaterThan(4), SOON);
};
const reset = () =>
  Object.assign(hooks, {
    copy: null,
    link: null,
    most: 0,
    started: [],
    ended: [],
    failed: 0,
    removedWhile: [],
  });

beforeEach(async () => {
  root = tempDir("side-by-side");
  dataDir = join(root, "workspace");
  const { server } = await startServer({ dataDir });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
    });
    const { user } = (await response.json()) as { user: { id: string } };
    ids = Array.from({ length: COUNT }, (_, index) => {
      const { id } = server.store.files.create({
        channelId: server.store.channels.byName("general")!.id,
        userId: user.id,
        name: `file ${index}.bin`,
        mime: "application/octet-stream",
        size: bytesOf(index).length,
        width: null,
        height: null,
      });
      return id;
    });
  } finally {
    await server.stop();
  }
  ids.forEach((id, index) => writeFileSync(join(dataDir, "files", id), bytesOf(index)));
  ids.sort();
  reset();
});
afterEach(() => {
  reset();
  removeDir(root);
});

/** Every file under `dir` with its bytes, so two folders can be compared whole. */
const contents = (dir: string) =>
  Object.fromEntries(
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((name) => statSync(join(dir, name)).isFile())
      .sort()
      .map((name) => [name, readFileSync(join(dir, name)).toString("base64")]),
  );

/** Fails the copy at `index` while the one beside it is under way, and holds that one up. */
function failCopying(index: number) {
  const beside = ids[index === 0 ? 1 : index - 1]!;
  hooks.copy = async (name) => {
    if (name === beside) {
      await vi.waitFor(() => expect(hooks.failed).toBe(1), SOON);
      await giveWay();
    }
    if (name !== ids[index]) return;
    await vi.waitFor(() => expect(hooks.started).toContain(beside), SOON);
    throw Object.assign(new Error("ENOSPC: disk full"), { code: "ENOSPC" });
  };
}

describe("a backup of several attachments at a time", () => {
  it("lists them in the same order, lost ones too, whichever finishes first", async () => {
    // Four lost: two before it starts, gone and cut short, and two while it runs.
    rmSync(join(dataDir, "files", ids[3]!));
    writeFileSync(join(dataDir, "files", ids[9]!), "cut");
    hooks.copy = async (name, from) => {
      if (name === ids[20]) rmSync(from);
      // Changed on the way: its size no longer matches its row.
      if (name === ids[14]) writeFileSync(from, "changed");
      await firstEndsLate(name);
    };
    const out = join(root, "backup");
    const manifest = await backupWorkspace({ dataDir, out });

    const lost = [3, 9, 14, 20].map((index) => ids[index]!);
    expect(manifest.files.map((file) => file.name)).toEqual(ids.filter((id) => !lost.includes(id)));
    expect(manifest.lost?.map((file) => [file.name, file.foundBytes])).toEqual([
      [lost[0], null],
      [lost[1], 3],
      [lost[2], 7],
      [lost[3], null],
    ]);
    expect(readdirSync(join(out, "files")).sort()).toEqual(manifest.files.map((file) => file.name));
    expect(hooks.ended[0]).not.toBe(ids[0]);
    expect(hooks.most).toBeLessThanOrEqual(8);
    hooks.copy = null;
    // The same as taking them again in order, with the same checksums.
    const again = await backupWorkspace({ dataDir, out: join(root, "again") });
    expect(again.files).toEqual(manifest.files);
  });

  it.each([0, COUNT / 2, COUNT - 1])(
    "fails whole when file %i cannot be copied, once the others have ended",
    async (index) => {
      failCopying(index);
      const out = join(root, "backup");
      await expect(backupWorkspace({ dataDir, out })).rejects.toThrow(/disk full/);
      expect(hooks.removedWhile).toEqual([0]);
      expect(readdirSync(root)).toEqual(["workspace"]);
      // None is started once one has failed: at most the few already under way.
      expect(hooks.started.length).toBeLessThanOrEqual(index + 8);
    },
  );

  it("copies a large file by itself, so the disk is left for those using the server", async () => {
    const large = [1, 2, 8, 9, COUNT - 1].map((index) => ids[index]!);
    const bytes = 5 * 1024 * 1024;
    const db = new DatabaseSync(join(dataDir, "workspace.db"));
    for (const id of large) {
      truncateSync(join(dataDir, "files", id), bytes);
      db.prepare("UPDATE files SET size = ? WHERE id = ?").run(bytes, id);
    }
    db.close();
    const beside: number[] = [];
    hooks.copy = async (name) => {
      if (!large.includes(name)) return giveWay();
      beside.push(hooks.running - 1);
      await giveWay();
      beside.push(hooks.running - 1);
    };
    await backupWorkspace({ dataDir, out: join(root, "backup") });
    expect(beside).toEqual(Array(large.length * 2).fill(0));
    expect(hooks.most).toBeGreaterThan(1);
  });

  it("reports the failure of the first file in order when several fail", async () => {
    hooks.copy = async (name) => {
      const index = ids.indexOf(name);
      if (index < 2) return;
      if (index === 2) await vi.waitFor(() => expect(hooks.failed).toBeGreaterThan(0), SOON);
      throw new Error(`could not copy file ${index}`);
    };
    await expect(backupWorkspace({ dataDir, out: join(root, "backup") })).rejects.toThrow(
      "could not copy file 2",
    );
  });

  it("copies the rest when links stop working halfway", async () => {
    const first = join(root, "first");
    await backupWorkspace({ dataDir, out: first });
    let links = 0;
    hooks.link = () => {
      if (++links > 6) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
    };
    const second = join(root, "second");
    await backupWorkspace({ dataDir, out: second, linkFrom: first });
    const linked = ids.filter((id) => statSync(join(second, "files", id)).nlink === 2);
    expect(linked).toHaveLength(6);
    // Only those already under way when it stopped may have tried as well.
    expect(links).toBeLessThanOrEqual(6 + 8);
    expect((await verifyBackup(second)).files).toEqual((await verifyBackup(first)).files);
  });
});

describe("a restore of several attachments at a time", () => {
  let backupDir: string;
  beforeEach(async () => {
    backupDir = join(root, "backup");
    await backupWorkspace({ dataDir, out: backupDir });
    writeFileSync(join(dataDir, "newer.txt"), "written after the backup");
    reset();
  });

  it("puts back every byte, whichever finishes first", async () => {
    hooks.copy = firstEndsLate;
    await restoreWorkspace({ backupDir, dataDir });
    expect(contents(dataDir)).toEqual(contents(backupDir));
  });

  it.each([0, COUNT / 2, COUNT - 1])(
    "leaves the workspace as it was when file %i cannot be copied",
    async (index) => {
      const before = contents(dataDir);
      failCopying(index);
      await expect(restoreWorkspace({ backupDir, dataDir })).rejects.toThrow(/disk full/);
      expect(hooks.removedWhile).toEqual([0]);
      expect(contents(dataDir)).toEqual(before);
      expect(readdirSync(root).sort()).toEqual(["backup", "workspace"]);
      // Let go of, so it can be started or restored again.
      holdWorkspace(dataDir, "a test").release();
    },
  );

  it("refuses a backup with damaged files, naming the first of them", async () => {
    const before = contents(dataDir);
    for (const index of [COUNT - 1, 17, 5]) {
      writeFileSync(join(backupDir, "files", ids[index]!), bytesOf(index).fill(0));
      await expect(restoreWorkspace({ backupDir, dataDir })).rejects.toThrow(
        `${ids[index]} does not match its checksum`,
      );
    }
    rmSync(join(backupDir, "files", ids[2]!));
    await expect(verifyBackup(backupDir)).rejects.toThrow(`${ids[2]} is missing`);
    expect(contents(dataDir)).toEqual(before);
    expect(readdirSync(root).sort()).toEqual(["backup", "workspace"]);
  });
});
