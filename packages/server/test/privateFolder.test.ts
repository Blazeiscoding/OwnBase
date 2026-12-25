import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { backupWorkspace } from "../src/backups/backup.js";
import type { WorkspaceServer } from "../src/server.js";
import { register, removeDir, startServer, tempDir } from "./harness.js";

/**
 * A workspace's folder holds every message, sign-in secret and key, so only
 * the account the server runs as may open it: folders 0700, files 0600, and
 * a folder an older server left readable is made private when it starts.
 * Windows keeps permissions of its own.
 */
let server: WorkspaceServer | undefined;
const folders: string[] = [];

afterEach(async () => {
  await server?.stop();
  server = undefined;
  for (const folder of folders.splice(0)) removeDir(folder);
});

const modeOf = (path: string) => statSync(path).mode & 0o777;

/** A path for a workspace that is not there yet. */
function newWorkspacePath(): string {
  const parent = tempDir("private");
  folders.push(parent);
  return join(parent, "workspace");
}

/** Starts a server on `dataDir`, keeping the lines it logs. */
async function start(dataDir: string): Promise<string[]> {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  ({ server } = await startServer({ dataDir, logger: { stream } }));
  return lines;
}

const madePrivate = (lines: string[]) =>
  lines.filter((line) => line.includes("now this account's alone"));

describe.skipIf(process.platform === "win32")("a workspace's folder", () => {
  it("is made for the server's account alone, with its database and attachments", async () => {
    const dataDir = newWorkspacePath();
    await start(dataDir);
    await register(`http://127.0.0.1:${server!.port}`, "maya");

    expect(modeOf(dataDir)).toBe(0o700);
    expect(modeOf(join(dataDir, "files"))).toBe(0o700);
    // SQLite gives its log and shared memory the database's own permissions.
    for (const name of ["workspace.db", "workspace.db-wal", "workspace.db-shm"])
      expect([name, modeOf(join(dataDir, name))]).toEqual([name, 0o600]);
  });

  it("is made private when an older server left it readable, and says so once", async () => {
    const dataDir = newWorkspacePath();
    await start(dataDir);
    await server!.stop();
    server = undefined;
    chmodSync(dataDir, 0o755);
    chmodSync(join(dataDir, "files"), 0o755);
    chmodSync(join(dataDir, "workspace.db"), 0o644);

    const lines = await start(dataDir);
    expect(madePrivate(lines)).toHaveLength(1);
    expect(modeOf(dataDir)).toBe(0o700);
    expect(modeOf(join(dataDir, "files"))).toBe(0o700);
    expect(modeOf(join(dataDir, "workspace.db"))).toBe(0o600);
    await server!.stop();
    server = undefined;

    // Already private, there is nothing more to say.
    expect(madePrivate(await start(dataDir))).toEqual([]);
  });

  it("is backed up into a folder for the same account alone", async () => {
    const dataDir = newWorkspacePath();
    await start(dataDir);
    await server!.stop();
    server = undefined;
    const parent = tempDir("private-backup");
    folders.push(parent);
    const out = join(parent, "backups", "first");
    await backupWorkspace({ dataDir, out });
    expect(modeOf(join(parent, "backups"))).toBe(0o700);
    expect(modeOf(out)).toBe(0o700);
    expect(modeOf(join(out, "files"))).toBe(0o700);
  });
});
