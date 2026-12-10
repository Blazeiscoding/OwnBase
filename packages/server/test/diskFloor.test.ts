import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import { DiskFloor, defaultFloorBytes, type DiskStat } from "../src/storageBudget.js";

/**
 * The free-disk floor: uploads are refused before they take the last of the
 * disk the database also needs, and a database that still finds the disk
 * full says so in plain words rather than "internal".
 */
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, statfsSync: vi.fn(actual.statfsSync) };
});

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;

/** A disk of `totalBytes` with `freeBytes` free, in 4 KiB blocks. */
function disk(totalBytes: number, freeBytes: number) {
  return { bsize: 4096, blocks: totalBytes / 4096, bavail: freeBytes / 4096 };
}

describe("the floor itself", () => {
  it("keeps 1 GiB free, or 2% of a disk larger than 50 GiB", () => {
    expect(defaultFloorBytes(10 * GiB)).toBe(GiB);
    expect(defaultFloorBytes(500 * GiB)).toBe(10 * GiB);
  });

  it("refuses what would go below it, counting what it let through since it asked", () => {
    const statfs = vi.fn<DiskStat>(() => disk(10 * GiB, GiB + 10 * MiB));
    const floor = new DiskFloor("/data", undefined, statfs, () => 0);
    expect(floor.take(6 * MiB)).toBe(true);
    // 4 MiB is left above the floor, though the disk has not been asked again.
    expect(floor.take(5 * MiB)).toBe(false);
    expect(floor.take(4 * MiB)).toBe(true);
    expect(statfs).toHaveBeenCalledTimes(1);
  });

  it("asks the disk again once a second", () => {
    let now = 0;
    const statfs = vi.fn<DiskStat>(() => disk(10 * GiB, 2 * GiB));
    const floor = new DiskFloor("/data", undefined, statfs, () => now);
    for (let i = 0; i < 100; i++) floor.take(64 * 1024);
    expect(statfs).toHaveBeenCalledTimes(1);
    now = 1000;
    floor.take(64 * 1024);
    expect(statfs).toHaveBeenCalledTimes(2);
  });

  it("uses the host's floor when set", () => {
    const statfs: DiskStat = () => disk(10 * GiB, 200 * MiB);
    expect(new DiskFloor("/data", 100 * MiB, statfs, () => 0).take(50 * MiB)).toBe(true);
    expect(new DiskFloor("/data", 100 * MiB, statfs, () => 0).take(150 * MiB)).toBe(false);
  });

  it("refuses nothing when the disk cannot say how full it is", () => {
    const statfs: DiskStat = () => {
      throw new Error("ENOSYS");
    };
    expect(new DiskFloor("/data", undefined, statfs, () => 0).take(GiB)).toBe(true);
  });
});

describe("uploading near a full disk", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string;
  let base: string;
  let token: string;
  let channelId: string;

  async function start(minFreeDiskBytes?: number) {
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
      rateLimits: false,
      ...(minFreeDiskBytes === undefined ? {} : { minFreeDiskBytes }),
    });
    base = `http://127.0.0.1:${server.port}`;
    const res = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
    });
    token = ((await res.json()) as { token: string }).token;
    channelId = server.store.channels.byName("general")!.id;
  }

  async function upload(bytes: number) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), "big.bin");
    const res = await fetch(`${base}/api/channels/${channelId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    return { status: res.status, body: (await res.json()) as { error?: string } };
  }

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-disk-floor-"));
    // 1 MiB above the default floor of a 10 GiB disk.
    vi.mocked(statfsSync).mockImplementation((() => disk(10 * GiB, GiB + MiB)) as never);
  });

  afterEach(async () => {
    vi.mocked(statfsSync).mockReset();
    await server?.stop();
    server = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("refuses an upload that would go below the floor, and keeps nothing of it", async () => {
    await start();
    expect((await upload(512 * 1024)).status).toBe(201);
    const refused = await upload(2 * MiB);
    expect(refused.status).toBe(507);
    expect(refused.body.error).toBe("storage_quota_exceeded");
    expect(readdirSync(join(dataDir, "files"))).toHaveLength(1);
  });

  it("lets the host turn it off with 0", async () => {
    await start(0);
    expect((await upload(2 * MiB)).status).toBe(201);
  });
});

describe("a database that finds the disk full", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("answers 507 disk_full in plain words, not 500 internal", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-disk-full-"));
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
      rateLimits: false,
    });
    const base = `http://127.0.0.1:${server.port}`;
    const res = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
    });
    const { token } = (await res.json()) as { token: string };
    const channelId = server.store.channels.byName("general")!.id;

    // The database's own size cap stands in for the disk: SQLite answers
    // SQLITE_FULL either way.
    const db = (server.store as unknown as { db: import("node:sqlite").DatabaseSync }).db;
    const { page_count } = db.prepare("PRAGMA page_count").get() as { page_count: number };
    db.exec(`PRAGMA max_page_count = ${page_count}`);

    let answer: { status: number; body: { error?: string; message?: string } } | undefined;
    for (let i = 0; i < 200 && answer?.status !== 507; i++) {
      const sent = await fetch(`${base}/api/channels/${channelId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: `${"words ".repeat(500)}${i}`, nonce: `n-${i}` }),
      });
      answer = { status: sent.status, body: (await sent.json()) as { error?: string } };
      expect([201, 507]).toContain(answer.status);
    }
    expect(answer).toEqual({
      status: 507,
      body: {
        error: "disk_full",
        message:
          "The server's disk is full, so nothing new can be saved. Ask whoever hosts it to free space.",
      },
    });
    db.exec("PRAGMA max_page_count = 1073741823");
  });
});
