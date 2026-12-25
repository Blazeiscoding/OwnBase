import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupWorkspace,
  lostAttachmentsNote,
  restoreWorkspace,
  verifyBackup,
  type BackupManifest,
} from "../src/backups/backup.js";
import { BackupSchedule } from "../src/backups/backupSchedule.js";
import { backupZipEntries, withBackupFolder } from "../src/backups/workspaceCopy.js";
import { zipArchive } from "../src/backups/zip.js";
import { findMissingAttachments } from "../src/backups/missingFiles.js";
import type { WorkspaceServer } from "../src/server.js";
import { register, removeDir, request, startServer, tempDir, type Account } from "./harness.js";

const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));

let server: WorkspaceServer | undefined;
let root: string;
let dataDir: string;
let base: string;
let owner: Account;
let general: string;

beforeEach(async () => {
  root = tempDir("lost-files");
  dataDir = join(root, "data");
  ({ server, base } = await startServer({
    dataDir,
    workspaceName: "Lost Files",
  }));
  owner = await register(base, "owner");
  general = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  removeDir(root);
});

/** Posts a message with one attachment of `bytes`, and gives the attachment's and message's ids. */
async function post(name: string, bytes: number[]) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes)]), name);
  const uploaded = await fetch(`${base}/api/channels/${general}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}` },
    body: form,
  });
  const { file } = (await uploaded.json()) as { file: { id: string } };
  const sent = await request(base, `/api/channels/${general}/messages`, {
    token: owner.token,
    body: { text: name, fileIds: [file.id] },
  });
  return { fileId: file.id, messageId: sent.body.message.id as string };
}

/** Three attachments, then one file deleted and one cut short, with the server stopped. */
async function loseTwo() {
  const kept = await post("kept.bin", [1, 2, 3, 4, 5]);
  const gone = await post("gone.bin", [6, 7, 8]);
  const short = await post("short.bin", [9, 10, 11, 12]);
  await server!.stop();
  server = undefined;
  rmSync(join(dataDir, "files", gone.fileId));
  truncateSync(join(dataDir, "files", short.fileId), 1);
  return { kept, gone, short };
}

describe("a backup with attachments missing from the workspace folder", () => {
  it("backs up the rest and lists a deleted and a truncated file as lost", async () => {
    const { kept, gone, short } = await loseTwo();
    const out = join(root, "backup");
    const manifest = await backupWorkspace({ dataDir, out });

    expect(manifest.files.map((entry) => entry.name)).toEqual([kept.fileId]);
    expect(manifest.lost).toEqual(
      expect.arrayContaining([
        {
          name: gone.fileId,
          fileName: "gone.bin",
          messageId: gone.messageId,
          channelId: general,
          channelName: "general",
          bytes: 3,
          foundBytes: null,
        },
        {
          name: short.fileId,
          fileName: "short.bin",
          messageId: short.messageId,
          channelId: general,
          channelName: "general",
          bytes: 4,
          foundBytes: 1,
        },
      ]),
    );
    expect(manifest.lost).toHaveLength(2);
    await expect(verifyBackup(out)).resolves.toMatchObject({
      lost: manifest.lost,
    });

    const note = lostAttachmentsNote(manifest)!;
    expect(note).toMatch(/^2 attachments were missing or the wrong size/);
    expect(note).toContain(`#general (message ${gone.messageId})`);
    expect(note).not.toContain("gone.bin");
    expect(lostAttachmentsNote({})).toBeNull();
  });

  it("restores, from the folder and from a zip of it, with the copied file intact", async () => {
    const { kept, gone } = await loseTwo();
    const out = join(root, "backup");
    const manifest = await backupWorkspace({ dataDir, out });
    const zip = join(root, "copy.zip");
    const archive = zipArchive(await backupZipEntries(out), manifest.createdAt);
    const chunks: Buffer[] = [];
    for await (const chunk of archive.open()) chunks.push(chunk as Buffer);
    writeFileSync(zip, Buffer.concat(chunks));
    await withBackupFolder(zip, (dir) => verifyBackup(dir));

    removeDir(dataDir);
    await restoreWorkspace({ backupDir: out, dataDir });
    ({ server, base } = await startServer({ dataDir }));
    const login = await request(base, "/api/auth/login", {
      body: { handle: "owner", password: "password123" },
    });
    const token = login.body.token as string;
    const blob = await fetch(`${base}/api/files/${kept.fileId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
    // Lost before the backup, so still unavailable, as it was.
    const missing = await fetch(`${base}/api/files/${gone.fileId}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missing.status).toBe(404);
  });

  it("still checks every copied file, and every lost one against the database", async () => {
    await loseTwo();
    const out = join(root, "backup");
    const manifest = await backupWorkspace({ dataDir, out });
    const rewrite = (change: Partial<BackupManifest>) =>
      writeFileSync(join(out, "manifest.json"), JSON.stringify({ ...manifest, ...change }));

    // A copied file that changed is damage, lost list or not.
    const copied = join(out, "files", manifest.files[0]!.name);
    const bytes = readFileSync(copied);
    writeFileSync(copied, Buffer.from([0, 0, 0, 0, 0]));
    await expect(verifyBackup(out)).rejects.toThrow(/does not match its checksum/);
    writeFileSync(copied, bytes);

    // Dropping a lost entry leaves a row with no file: incomplete.
    rewrite({ lost: manifest.lost!.slice(1) });
    await expect(verifyBackup(out)).rejects.toThrow(/incomplete/);
    // A lost entry at another size than the database's is not the same file.
    rewrite({
      lost: manifest.lost!.map((entry) => ({
        ...entry,
        bytes: entry.bytes + 1,
      })),
    });
    await expect(verifyBackup(out)).rejects.toThrow(/incomplete/);
    // One the database never had is refused too.
    rewrite({
      lost: [...manifest.lost!, { ...manifest.lost![0]!, name: "NOSUCHFILE" }],
    });
    await expect(verifyBackup(out)).rejects.toThrow(/does not have/);
    // Listed both as copied and as lost.
    rewrite({
      lost: [...manifest.lost!, { ...manifest.lost![0]!, name: manifest.files[0]!.name }],
    });
    await expect(verifyBackup(out)).rejects.toThrow(/duplicate/);

    rewrite({});
    await expect(verifyBackup(out)).resolves.toBeDefined();
  });

  it("is a scheduled backup that succeeds, with one warning saying how many and where", async () => {
    const { gone } = await loseTwo();
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const schedule = new BackupSchedule({
      dir: join(root, "backups"),
      everyMs: 24 * 3600_000,
      keep: 7,
      log,
      run: (out) => backupWorkspace({ dataDir, out }),
    });
    await schedule.runNow();
    await schedule.stop();
    expect(schedule.status()).toMatchObject({ failures: 0, lastError: null });
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: 1, lost: 2 }),
      "scheduled backup done",
    );
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![1]).toContain(`message ${gone.messageId}`);
  });

  it("keeps the newest older backup that has a lost file, past keep, until the file is back", async () => {
    const kept = await post("kept.bin", [1, 2, 3]);
    await server!.stop();
    server = undefined;
    const dir = join(root, "backups");
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    let clock = Date.UTC(2026, 0, 1);
    const schedule = new BackupSchedule({
      dir,
      everyMs: 24 * 3600_000,
      keep: 1,
      log,
      now: () => clock,
      run: (out) => backupWorkspace({ dataDir, out }),
    });
    const names = () =>
      readdirSync(dir)
        .filter((name) => name.startsWith("backup-"))
        .sort();
    await schedule.runNow();
    const [withFile] = names();

    const blob = join(dataDir, "files", kept.fileId);
    const bytes = readFileSync(blob);
    rmSync(blob);
    for (let day = 1; day <= 2; day++) {
      clock += 24 * 3600_000;
      await schedule.runNow();
      expect(names()).toHaveLength(2);
      expect(names()[0]).toBe(withFile);
    }
    await expect(verifyBackup(join(dir, withFile!))).resolves.toMatchObject({
      files: [{ name: kept.fileId }],
    });

    writeFileSync(blob, bytes);
    clock += 24 * 3600_000;
    await schedule.runNow();
    await schedule.stop();
    expect(names()).toHaveLength(1);
    expect(names()[0]).not.toBe(withFile);
  });

  it("leaves the field out when nothing is lost, as older backups have it", async () => {
    await post("kept.bin", [1, 2, 3]);
    await server!.stop();
    server = undefined;
    const out = join(root, "backup");
    const manifest = await backupWorkspace({ dataDir, out });
    expect(manifest).not.toHaveProperty("lost");
    expect(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))).not.toHaveProperty("lost");
  });
});

describe("check-files", () => {
  it("lists each missing or short attachment with its message, channel and sender", async () => {
    const { gone, short } = await loseTwo();
    const found = await findMissingAttachments(dataDir);
    expect(found.checked).toBe(3);
    expect(found.missing).toEqual([
      expect.objectContaining({
        id: gone.fileId,
        fileName: "gone.bin",
        messageId: gone.messageId,
        channelName: "general",
        uploader: "owner",
        bytes: 3,
        foundBytes: null,
      }),
      expect.objectContaining({ id: short.fileId, foundBytes: 1, bytes: 4 }),
    ]);
  });

  it("says so on the command line, and ends with 1 when it finds any", async () => {
    const { gone } = await loseTwo();
    const child = spawn(
      process.execPath,
      ["--import", "tsx", main, "check-files", "--data", dataDir],
      {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout!.on("data", (chunk) => (output += String(chunk)));
    child.stderr!.on("data", (chunk) => (output += String(chunk)));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code).toBe(1);
    expect(output).toContain("2 of 3 attachments are missing or the wrong size");
    expect(output).toContain(`${gone.fileId}  "gone.bin"  missing`);
    expect(output).toContain(`in #general, message ${gone.messageId}, sent by @owner`);
    expect(output).toContain("1 of 4 bytes");
  });

  it("verify-backup and restore say how many attachments the backup lists as missing", async () => {
    await loseTwo();
    const out = join(root, "backup");
    await backupWorkspace({ dataDir, out });
    for (const args of [
      ["verify-backup", "--from", out],
      ["restore", "--from", out, "--data", join(root, "restored")],
    ]) {
      const child = spawn(process.execPath, ["--import", "tsx", main, ...args], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout!.on("data", (chunk) => (output += String(chunk)));
      child.stderr!.on("data", (chunk) => (output += String(chunk)));
      const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
      expect(code).toBe(0);
      expect(output).toContain(
        "It lists 2 attachments missing from the workspace when it was taken",
      );
    }
  });
});
