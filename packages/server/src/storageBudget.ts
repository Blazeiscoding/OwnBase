import { readdirSync, statfsSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

/**
 * Accounts for stored blobs and reserves chunks before concurrent streams write
 * them, so the limit holds against uploads arriving at once rather than only
 * against one at a time.
 *
 * Reserving per chunk means two streams that reach the wall together can each
 * be holding part of the remaining space, and both are then refused even though
 * either alone would have fitted. That is the deliberate trade: the alternative
 * is reserving the maximum file size up front, which would cap concurrent
 * uploads at limit/maxFileSize however small they actually are. Refusing is
 * recoverable — the space is released and a retry succeeds — so the property
 * worth keeping is that the limit is never exceeded.
 */
export class StorageBudget {
  private files = new Map<string, number>();
  usedBytes = 0;

  /**
   * Counts the blobs in `directory`. `recorded` is the size the database has
   * for each it knows, and only the others, left by a crash or waiting to be
   * removed, are asked of the disk: asking for each of 20,000 took 0.2 s of
   * every start, or more with a cold disk cache.
   */
  constructor(
    directory: string | null,
    readonly limitBytes: number | null,
    private readonly floor: DiskFloor | null = null,
    recorded: ReadonlyMap<string, number> = new Map(),
  ) {
    if (directory)
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const size = recorded.get(entry.name) ?? statSync(join(directory, entry.name)).size;
        this.files.set(entry.name, size);
        this.usedBytes += size;
      }
  }

  reserve(id: string, bytes: number): boolean {
    if (this.limitBytes !== null && bytes > this.limitBytes - this.usedBytes) return false;
    if (this.floor && !this.floor.take(bytes)) return false;
    this.files.set(id, (this.files.get(id) ?? 0) + bytes);
    this.usedBytes += bytes;
    return true;
  }

  /**
   * Whether an upload of `bytes` would be taken now, for bytes kept in the
   * database instead: link preview pictures. They do not count as storage
   * used, only against the free disk space.
   */
  hasRoom(bytes: number): boolean {
    if (this.limitBytes !== null && bytes > this.limitBytes - this.usedBytes) return false;
    return !this.floor || this.floor.take(bytes);
  }

  /** How many blobs the budget is counting. */
  get count(): number {
    return this.files.size;
  }

  /** Every blob the budget is counting, for reconciling against the database. */
  storedIds(): string[] {
    return [...this.files.keys()];
  }

  release(id: string): void {
    this.usedBytes -= this.files.get(id) ?? 0;
    this.files.delete(id);
  }
}

/** The free space kept when the host sets none: 1 GiB, or 2% of a larger disk. */
export function defaultFloorBytes(totalBytes: number): number {
  return Math.max(2 ** 30, Math.ceil(totalBytes * 0.02));
}

/** The parts of `statfsSync` the floor reads, so a test can stand in for the disk. */
export type DiskStat = (path: string) => { bavail: number; blocks: number; bsize: number };

/**
 * Keeps free space on the disk that holds the workspace, so uploads cannot
 * fill it and stop every database write with it: messages, read marks,
 * sign-ins and backups all need room. Uploads are refused while chat goes on.
 *
 * Asking the disk for every 64 KiB chunk would cost a system call per chunk,
 * so its answer is kept for a second, less what was taken since.
 */
export class DiskFloor {
  private stat: { at: number; free: number; floor: number } | null = null;
  private takenSinceStat = 0;

  /** `minFreeBytes` undefined keeps `defaultFloorBytes`. */
  constructor(
    private readonly directory: string,
    private readonly minFreeBytes: number | undefined,
    private readonly statfs: DiskStat = statfsSync,
    private readonly now: () => number = Date.now,
    private readonly maxAgeMs = 1000,
  ) {}

  /** Whether `bytes` more still leaves the floor free; if so, counts them. */
  take(bytes: number): boolean {
    const at = this.now();
    if (!this.stat || at - this.stat.at >= this.maxAgeMs) {
      try {
        const disk = this.statfs(this.directory);
        const total = disk.blocks * disk.bsize;
        this.stat = {
          at,
          free: disk.bavail * disk.bsize,
          floor: this.minFreeBytes ?? defaultFloorBytes(total),
        };
      } catch {
        // A disk that cannot say how full it is refuses nothing on that account.
        this.stat = { at, free: Infinity, floor: 0 };
      }
      this.takenSinceStat = 0;
    }
    if (this.stat.free - this.takenSinceStat - bytes < this.stat.floor) return false;
    this.takenSinceStat += bytes;
    return true;
  }
}

/**
 * Makes the names of files just written in `directory` survive a power cut,
 * as their bytes do once written with `flush`. Without it the database could
 * keep a file's row, written with synchronous=FULL, while the file is gone,
 * and every backup after would stop at it. Windows cannot open a folder to
 * flush it and keeps names with the file, and some file systems refuse; both
 * are left as they are.
 */
export async function syncFolder(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  let folder;
  try {
    folder = await open(directory, "r");
    await folder.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "EISDIR" && code !== "EPERM" && code !== "ENOTSUP") throw err;
  } finally {
    await folder?.close();
  }
}
