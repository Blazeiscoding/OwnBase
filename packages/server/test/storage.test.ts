import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs, { readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { StorageUsage } from "@ownbase/protocol";
import { connect } from "node:net";
import type { WorkspaceServer } from "../src/server.js";
import type { ServerOptions } from "../src/options.js";
import { ulid } from "../src/ids.js";
import { syncFolder } from "../src/storageBudget.js";
import { removeDir, startServer, tempDir } from "./harness.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, statSync: vi.fn(actual.statSync) };
});
vi.mock("../src/storageBudget.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/storageBudget.js")>();
  return { ...actual, syncFolder: vi.fn(actual.syncFolder) };
});

let server: WorkspaceServer | undefined;
let dataDir: string;
let base: string;
let token: string;
let channelId: string;

const MAX_FILE = 1024 * 1024;

async function start(
  maxStorageBytes?: number,
  abandonedUploadTtlMs?: number,
  httpTimeouts?: ServerOptions["httpTimeouts"],
) {
  ({ server, base } = await startServer({
    dataDir,
    maxFileSize: MAX_FILE,
    maxStorageBytes,
    abandonedUploadTtlMs,
    httpTimeouts,
    rateLimits: {},
  }));
}

async function stop() {
  await server?.stop();
  server = undefined;
}

/** Registers on first start, signs in again after a restart. */
async function signIn() {
  const existing = server!.store.people.authByHandle("owner");
  const res = await fetch(`${base}/api/auth/${existing ? "login" : "register"}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      handle: "owner",
      password: "password123",
      ...(existing ? {} : { displayName: "Owner" }),
    }),
  });
  const body = (await res.json()) as any;
  token = body.token;
  channelId = server!.store.channels.byName("general")!.id;
}

/** Uploads `bytes` of filler and reports what the server made of it. */
async function upload(bytes: number, name = `blob-${bytes}.bin`, type = "") {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes).fill(7)], { type }), name);
  const res = await fetch(`${base}/api/channels/${channelId}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function usage(): Promise<StorageUsage> {
  const res = await fetch(`${base}/api/storage`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return (await res.json()) as StorageUsage;
}

const blobsOnDisk = () => readdirSync(join(dataDir, "files"));

beforeEach(() => {
  dataDir = tempDir("storage");
});

afterEach(async () => {
  vi.useRealTimers();
  await stop();
  removeDir(dataDir);
});

describe("workspace storage quota", () => {
  it("reports what is used, allowed and left", async () => {
    await start(400 * 1024);
    await signIn();
    expect(await usage()).toEqual({
      usedBytes: 0,
      limitBytes: 400 * 1024,
      availableBytes: 400 * 1024,
      maxFileBytes: MAX_FILE,
    });

    expect((await upload(100 * 1024)).status).toBe(201);
    const after = await usage();
    expect(after.usedBytes).toBe(100 * 1024);
    expect(after.availableBytes).toBe(300 * 1024);
  });

  it("refuses an upload that would not fit, and keeps nothing behind", async () => {
    await start(150 * 1024);
    await signIn();
    expect((await upload(100 * 1024)).status).toBe(201);
    const before = await usage();

    const refused = await upload(100 * 1024);
    expect(refused.status).toBe(507);
    expect(refused.body.error).toBe("storage_quota_exceeded");

    // The refused attempt leaves neither a blob nor a reservation behind, so
    // what still fits still fits.
    expect(blobsOnDisk()).toHaveLength(1);
    expect((await usage()).usedBytes).toBe(before.usedBytes);
    expect((await upload(40 * 1024)).status).toBe(201);
  });

  it("frees the space back when the attachment is deleted", async () => {
    await start(200 * 1024);
    await signIn();
    const uploaded = await upload(150 * 1024);
    expect(uploaded.status).toBe(201);
    // Filling it leaves no room for another.
    expect((await upload(100 * 1024)).status).toBe(507);

    const posted = await fetch(`${base}/api/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "with a file", nonce: "n1", fileIds: [uploaded.body.file.id] }),
    });
    expect(posted.status).toBe(201);
    const message = ((await posted.json()) as any).message;

    await fetch(`${base}/api/messages/${message.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    await expect.poll(async () => (await usage()).usedBytes).toBe(0);
    expect((await upload(100 * 1024)).status).toBe(201);
  });

  it("counts what is already on disk when the server restarts", async () => {
    await start(300 * 1024);
    await signIn();
    expect((await upload(120 * 1024)).status).toBe(201);
    await stop();

    await start(300 * 1024);
    await signIn();
    expect((await usage()).usedBytes).toBe(120 * 1024);
    // The restart did not forget it, so the remaining room is the remaining room.
    expect((await upload(200 * 1024)).status).toBe(507);
    expect((await upload(150 * 1024)).status).toBe(201);
  });

  it("takes recorded sizes from the database, asking the disk only for the rest", async () => {
    await start();
    await signIn();
    const picture = (await upload(120 * 1024, "photo.png", "image/png")).body.file;
    const preview = ulid();
    writeFileSync(join(dataDir, "files", preview), Buffer.alloc(8 * 1024));
    const added = server!.store.files.addPreview({
      id: preview,
      fileId: picture.id,
      userId: server!.store.people.authByHandle("owner")!.id,
      mime: "image/jpeg",
      size: 8 * 1024,
      width: 10,
      height: 10,
    });
    expect(added).toBe(true);
    // Not a name the server gives, so it is never removed, and always counted.
    writeFileSync(join(dataDir, "files", "put-here-by-hand"), Buffer.alloc(5 * 1024));
    await stop();

    vi.mocked(statSync).mockClear();
    await start();
    const asked = vi
      .mocked(statSync)
      .mock.calls.map(([path]) => String(path))
      .filter((path) => dirname(path) === join(dataDir, "files"));
    expect(asked.map((path) => basename(path))).toEqual(["put-here-by-hand"]);
    await signIn();
    expect((await usage()).usedBytes).toBe((120 + 8 + 5) * 1024);
  });

  it("never lets concurrent uploads take more room than there is", async () => {
    await start(250 * 1024);
    await signIn();
    // Either alone fits; together they do not. Reserving as the bytes arrive is
    // what stops both from being waved through on the same free space. Which of
    // them loses is not defined — both may, since they reach the wall together
    // holding part of it each — so the guarantees are that the limit holds and
    // that whatever is refused leaves nothing behind.
    const results = await Promise.all([upload(200 * 1024, "a.bin"), upload(200 * 1024, "b.bin")]);
    expect(results.filter((r) => r.status === 201).length).toBeLessThan(2);
    for (const refused of results.filter((r) => r.status !== 201)) {
      expect(refused.status).toBe(507);
    }

    const after = await usage();
    expect(after.usedBytes).toBeLessThanOrEqual(250 * 1024);
    expect(after.usedBytes).toBe(blobsOnDisk().length * 200 * 1024);

    // Whatever happened, the workspace is left usable rather than wedged: a
    // retry is judged on the room actually left, not on the failed attempts.
    const retry = await upload(200 * 1024, "c.bin");
    expect(retry.status).toBe(after.availableBytes! >= 200 * 1024 ? 201 : 507);
  });

  it("gives back the space an oversized file used before it was cut off", async () => {
    await start(4 * 1024 * 1024);
    await signIn();
    const rejected = await upload(2 * 1024 * 1024);
    expect(rejected.status).toBe(413);
    expect(blobsOnDisk()).toHaveLength(0);
    expect((await usage()).usedBytes).toBe(0);

    // The workspace is not quietly poorer for the attempt.
    expect((await upload(900 * 1024)).status).toBe(201);
  }, 30_000);

  it("keeps refusing when a limit is lowered below what is already stored", async () => {
    await start(500 * 1024);
    await signIn();
    expect((await upload(300 * 1024)).status).toBe(201);
    await stop();

    await start(100 * 1024);
    await signIn();
    const reported = await usage();
    expect(reported.usedBytes).toBe(300 * 1024);
    // Over the line rather than negative: there is no room, not minus room.
    expect(reported.availableBytes).toBe(0);
    expect((await upload(1024)).status).toBe(507);
  });
});

describe("an upload and a power cut", () => {
  it("has the bytes, then the file's name, on the disk before its row is recorded", async () => {
    await start();
    await signIn();
    const steps: string[] = [];
    // The node:fs object itself, which the write stream flushes through.
    const flush = fs.fsync;
    vi.spyOn(fs, "fsync").mockImplementation((fd, done) => {
      steps.push("bytes");
      flush(fd, done);
    });
    const folder = vi.mocked(syncFolder);
    const flushFolder = folder.getMockImplementation()!;
    folder.mockImplementation(async (directory) => {
      await flushFolder(directory);
      steps.push(`folder ${basename(directory)}`);
    });
    const create = server!.store.files.create.bind(server!.store.files);
    vi.spyOn(server!.store.files, "create").mockImplementation((file) => {
      steps.push("row");
      return create(file);
    });

    expect((await upload(256 * 1024)).status).toBe(201);
    expect(steps).toEqual(["bytes", "folder files", "row"]);
    vi.restoreAllMocks();
    folder.mockImplementation(flushFolder);
  });

  it("flushes a folder, and says so when there is none", async () => {
    await expect(syncFolder(dataDir)).resolves.toBeUndefined();
    if (process.platform !== "win32")
      await expect(syncFolder(join(dataDir, "missing"))).rejects.toThrow(/ENOENT/);
  });
});

describe("what an upload may carry", () => {
  /** Posts a form of `fields` extra fields of `fieldBytes` each, then a file. */
  async function uploadWith(fields: number, fieldBytes: number) {
    const form = new FormData();
    for (let i = 0; i < fields; i++) form.append(`extra${i}`, "x".repeat(fieldBytes));
    form.append("file", new Blob([new Uint8Array(10)]), "f.bin");
    const res = await fetch(`${base}/api/channels/${channelId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  it("refuses many large fields with a 413 before holding them, and keeps nothing", async () => {
    await start();
    await signIn();
    // 50 fields of 100 kB: the old limits held all 5 MB in memory per request.
    const refused = await uploadWith(50, 100 * 1024);
    expect(refused.status).toBe(413);
    expect(refused.body).toEqual({
      error: "too_many_parts",
      message: "Send one file per upload, with nothing extra.",
    });
    expect(blobsOnDisk()).toEqual([]);
    expect((await usage()).usedBytes).toBe(0);
  });

  /**
   * Sends an upload over a bare socket, its file in `pieces` writes `everyMs`
   * apart, and resolves with the status the server answered, or null if it
   * hung up without one, and when that was.
   */
  function sendSlowly(pieces: number, everyMs: number) {
    const boundary = "slowly";
    const head = Buffer.from(
      `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="slow.bin"\r\n` +
        `content-type: application/octet-stream\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const piece = Buffer.alloc(64, 7);
    const { port } = new URL(base);
    return new Promise<{ status: number | null; afterMs: number }>((resolve) => {
      const startedAt = Date.now();
      const socket = connect(Number(port), "127.0.0.1");
      let answer = "";
      let sent = 0;
      let timer: NodeJS.Timeout | undefined;
      socket.on("connect", () => {
        socket.write(
          `POST /api/channels/${channelId}/files HTTP/1.1\r\nhost: 127.0.0.1\r\n` +
            `authorization: Bearer ${token}\r\nconnection: close\r\n` +
            `content-type: multipart/form-data; boundary=${boundary}\r\n` +
            `content-length: ${head.length + pieces * piece.length + tail.length}\r\n\r\n`,
        );
        socket.write(head);
        timer = setInterval(() => {
          socket.write(piece);
          if (++sent === pieces) {
            clearInterval(timer);
            socket.write(tail);
          }
        }, everyMs);
      });
      socket.on("data", (chunk) => (answer += chunk.toString()));
      socket.on("error", () => {});
      socket.on("close", () => {
        clearInterval(timer);
        const status = /^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1];
        resolve({ status: status ? Number(status) : null, afterMs: Date.now() - startedAt });
      });
    });
  }

  it("cuts off a body sent too slowly to finish in time, and gives back its space", async () => {
    // Never quiet long enough for the idle limit: only the request limit ends it.
    // Both leave room for a busy machine to stall, which must not cut off the steady one.
    await start(undefined, undefined, { requestMs: 1_500, idleMs: 1_000 });
    await signIn();

    const steady = await sendSlowly(10, 5);
    expect(steady.status).toBe(201);

    const trickled = await sendSlowly(1_000, 100);
    expect(trickled.status).not.toBe(201);
    // It would take 100 seconds to finish.
    expect(trickled.afterMs).toBeLessThan(10_000);
    await vi.waitFor(async () => {
      expect(blobsOnDisk()).toHaveLength(1);
      expect((await usage()).usedBytes).toBe(640);
    });
  });
});

describe("abandoned uploads", () => {
  /** Moves the clock the server reads `ms` on, so uploads made before are that old. */
  function later(ms: number) {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(Date.now() + ms);
  }

  it("frees an upload nobody ever sent, and its space with it", async () => {
    await start(400 * 1024, 3600_000);
    await signIn();
    const uploaded = await upload(150 * 1024);
    expect(uploaded.status).toBe(201);
    const id = uploaded.body.file.id as string;

    // Still fresh: someone may be about to send it.
    expect(server!.expireAbandonedUploads()).toBe(0);
    expect((await usage()).usedBytes).toBe(150 * 1024);

    later(2 * 3600_000);
    expect(server!.expireAbandonedUploads()).toBe(1);
    await server!.flushFileDeletions();

    expect(blobsOnDisk()).toHaveLength(0);
    expect((await usage()).usedBytes).toBe(0);
    expect(server!.store.files.get(id)).toBeNull();
  });

  it("leaves an upload that was actually sent alone", async () => {
    await start(400 * 1024, 3600_000);
    await signIn();
    const uploaded = await upload(100 * 1024);
    const id = uploaded.body.file.id as string;
    const posted = await fetch(`${base}/api/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "sent", nonce: "n1", fileIds: [id] }),
    });
    expect(posted.status).toBe(201);

    later(90 * 24 * 3600_000);
    expect(server!.expireAbandonedUploads()).toBe(0);
    await server!.flushFileDeletions();
    expect(blobsOnDisk()).toEqual([id]);
  });

  it("keeps attachments a scheduled message is still waiting to send", async () => {
    await start(400 * 1024, 3600_000);
    await signIn();
    const uploaded = await upload(100 * 1024);
    const id = uploaded.body.file.id as string;

    // Scheduled well beyond the sweep line: its files are old by the time it sends.
    const scheduled = await fetch(`${base}/api/channels/${channelId}/scheduled`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        text: "later",
        sendAt: Date.now() + 7 * 24 * 3600_000,
        fileIds: [id],
        nonce: "later-1",
      }),
    });
    expect(scheduled.status).toBe(201);

    // Past the sweep line, and still before it sends.
    later(2 * 24 * 3600_000);
    expect(server!.expireAbandonedUploads()).toBe(0);
    await server!.flushFileDeletions();
    expect(blobsOnDisk()).toEqual([id]);
    expect((await usage()).usedBytes).toBe(100 * 1024);
  });

  it("reclaims a blob left behind by a crash between writing and recording it", async () => {
    await start(400 * 1024);
    await signIn();
    expect((await upload(50 * 1024)).status).toBe(201);
    await stop();

    // Exactly what a process killed mid-upload leaves: bytes on disk that no
    // row accounts for, counting against the cap with nothing to delete them.
    const stray = "01STRAYSTRAYSTRAYSTRAYSTRA";
    writeFileSync(join(dataDir, "files", stray), new Uint8Array(120 * 1024));

    await start(400 * 1024);
    await signIn();
    await server!.flushFileDeletions();
    expect(blobsOnDisk()).toHaveLength(1);
    expect(blobsOnDisk()).not.toContain(stray);
    // Its bytes came back too, rather than being charged to the workspace forever.
    expect((await usage()).usedBytes).toBe(50 * 1024);
  });
});
