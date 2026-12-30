import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rmdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as z from "zod";
import { SCHEMA_VERSION } from "../db.js";
import {
  holdFolder,
  holdWorkspacePath,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  WorkspaceInUseError,
  type WorkspaceHold,
} from "../core/ownership.js";
import { metaRows, WORKSPACE_DATABASE, WORKSPACE_NAME_ROW } from "../core/workspaceFile.js";
import { attachmentPlaces } from "./missingFiles.js";
import { SERVER_VERSION } from "../version.js";
import type { BackupEncryption } from "./encryption.js";
import { sealBackup } from "./sealed.js";
import { sideBySide } from "./sideBySide.js";

/** What a backup directory contains, and what it must still look like on restore. */
export interface BackupManifest {
  format: 1;
  createdAt: number;
  serverVersion: string;
  schemaVersion: number;
  workspaceName: string;
  counts: Record<string, number>;
  database: BackupEntry;
  files: BackupEntry[];
  /**
   * Attachments the workspace had a row for but whose file was missing or the
   * wrong size when the backup was taken, so they are not in it. Absent when
   * none were; verifying treats these as expected, never as damage.
   */
  lost?: LostAttachment[];
}

interface BackupEntry {
  name: string;
  bytes: number;
  sha256: string;
}

const bytesOf = (entry: BackupEntry) => entry.bytes;

/** An attachment left out of a backup because its file was gone or the wrong size. */
export interface LostAttachment {
  /** The attachment's id, as its file would be named. */
  name: string;
  fileName: string;
  messageId: string | null;
  channelId: string;
  /** Null for a direct message. */
  channelName: string | null;
  /** The size the database has for it. */
  bytes: number;
  /** What was on disk instead, or null when nothing was. */
  foundBytes: number | null;
}

const MANIFEST = "manifest.json";
const DATABASE = WORKSPACE_DATABASE;
const FILES = "files";
const COUNTED = [
  "users",
  "channels",
  "channel_members",
  "messages",
  "files",
  "friendships",
  "scheduled_messages",
] as const;

const entrySchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]+$/),
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const lostSchema = z.object({
  name: entrySchema.shape.name,
  fileName: z.string(),
  messageId: z.string().nullable(),
  channelId: z.string(),
  channelName: z.string().nullable(),
  bytes: entrySchema.shape.bytes,
  foundBytes: entrySchema.shape.bytes.nullable(),
});
const manifestSchema = z.object({
  format: z.literal(1),
  createdAt: z.number().int().nonnegative(),
  serverVersion: z.string(),
  schemaVersion: z.number().int().min(3),
  workspaceName: z.string(),
  counts: z
    .object(Object.fromEntries(COUNTED.map((name) => [name, z.number().int().nonnegative()])))
    .strict(),
  database: entrySchema.extend({ name: z.literal(DATABASE) }),
  files: z.array(entrySchema),
  lost: z.array(lostSchema).optional(),
});

/** Resolve existing ancestors too, so junctions cannot hide overlapping directories. */
async function canonical(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return join(await canonical(dirname(absolute)), relative(dirname(absolute), absolute));
  }
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return (
    rel === "" ||
    (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..\\`) && !rel.startsWith("../"))
  );
}

/** Refuses two directories when either is, or will be, inside the other. */
export async function separateDirectories(a: string, b: string): Promise<void> {
  const [left, right] = await Promise.all([canonical(a), canonical(b)]);
  if (contains(left, right) || contains(right, left)) {
    throw new Error(
      "Backup and workspace directories must be separate, with neither inside the other.",
    );
  }
}

async function regularFile(path: string): Promise<void> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error(`Backup contains a non-regular file: ${path}`);
}

/** The size of an attachment's file, or null when it is gone. Anything but a plain file is refused. */
async function attachmentBytes(path: string): Promise<number | null> {
  try {
    await regularFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  return (await stat(path)).size;
}

/**
 * One line for the owner about attachments a backup could not include, or
 * null when it has them all: how many, and where the first few were posted.
 * File names are left out, since the line goes to logs.
 */
export function lostAttachmentsNote(manifest: Pick<BackupManifest, "lost">): string | null {
  const lost = manifest.lost ?? [];
  if (lost.length === 0) return null;
  const where = lost
    .slice(0, 3)
    .map(
      (file) =>
        `${file.channelName ? `#${file.channelName}` : `channel ${file.channelId}`} (${
          file.messageId ? `message ${file.messageId}` : "not posted"
        })`,
    );
  if (lost.length > 3) where.push(`${lost.length - 3} more`);
  return `${lost.length} ${lost.length === 1 ? "attachment was" : "attachments were"} missing or the wrong size in the workspace folder, so the backup does not have ${lost.length === 1 ? "it" : "them"}: ${where.join(", ")}.`;
}

function snapshotDetails(db: DatabaseSync) {
  const schemaVersion = (db.prepare("PRAGMA user_version").get() as { user_version: number })
    .user_version;
  if (schemaVersion > SCHEMA_VERSION)
    throw new Error(
      "A newer version of OwnBase made this backup. Update OwnBase before restoring it.",
    );
  const files = db.prepare("SELECT id, size FROM files ORDER BY id").all() as {
    id: string;
    size: number;
  }[];
  const workspaceName = metaRows(db).getMeta(WORKSPACE_NAME_ROW) ?? "";
  return { schemaVersion, workspaceName, counts: countRows(db), files };
}

async function checksum(path: string): Promise<BackupEntry> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { name: path, bytes: (await stat(path)).size, sha256: hash.digest("hex") };
}

function countRows(db: DatabaseSync): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of COUNTED) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    counts[table] = row.n;
  }
  return counts;
}

// A capture in progress, so one an interrupted run left behind is found and finished.
const CAPTURE_PREFIX = ".ownbase-backup-";
const CAPTURE_RECORD = "operation.json";
const captureSchema = z
  .object({
    kind: z.literal("ownbase.backup-capture"),
    version: z.literal(1),
    id: z.uuid(),
    dataDir: z.string(),
    out: z.string(),
    preserveEmpty: z.boolean(),
  })
  .strict();

/** A journal and its lock stay outside the copy, including during publication. */
async function discardInterruptedCaptures(parent: string, dataDir: string): Promise<void> {
  for (const item of await readdir(parent, { withFileTypes: true })) {
    if (!item.isDirectory() || !item.name.startsWith(CAPTURE_PREFIX)) continue;
    const operation = join(parent, item.name);
    const recordPath = join(operation, CAPTURE_RECORD);
    let record: z.infer<typeof captureSchema>;
    try {
      await regularFile(recordPath);
      record = captureSchema.parse(JSON.parse(await readFile(recordPath, "utf8")));
      if (
        item.name !== `${CAPTURE_PREFIX}${record.id}` ||
        record.dataDir !== dataDir ||
        !isAbsolute(record.out) ||
        dirname(record.out) !== parent
      )
        continue;
    } catch {
      // A similarly named user folder or an unreadable record is not ours to remove.
      continue;
    }
    let hold;
    try {
      hold = holdFolder(operation, "a backup cleanup");
    } catch (error) {
      if (error instanceof WorkspaceInUseError) continue;
      throw error;
    }
    try {
      // A crash between removing an empty destination and publishing must not
      // lose the host's original directory. Nothing already there is changed.
      if (record.preserveEmpty && !existsSync(record.out)) await mkdir(record.out);
    } finally {
      hold.release();
    }
    // This exact operation has no live owner, and only its staging is removed.
    await rm(operation, { recursive: true, force: true });
  }
}

/** An encrypted backup is a new file, so nothing may be at its name yet. */
function freeFileName(out: string): false {
  if (existsSync(out))
    throw new Error(`${out} already exists. Choose a new file name for the encrypted backup.`);
  return false;
}

async function emptyDestination(out: string): Promise<boolean> {
  if (!existsSync(out)) return false;
  const info = await lstat(out);
  if (!info.isDirectory() || info.isSymbolicLink() || (await readdir(out)).length > 0)
    throw new Error(`${out} is not empty. Choose a new directory for the backup.`);
  return true;
}

/**
 * Captures a workspace into `out`.
 *
 * The database is copied with `VACUUM INTO`, which writes a consistent snapshot
 * including anything still sitting in the write-ahead log — the reason a plain
 * file copy of a running workspace is not a backup. Attachments are copied
 * afterwards using the snapshot's file inventory. An attachment whose file is
 * already missing or the wrong size is not copied: the manifest lists it as
 * lost, with where it was posted, and the rest is backed up and verified as
 * usual. One bad file used to fail every backup, so the workspace had none.
 * Removals are held while a backup runs; stop the server to be certain.
 *
 * With `linkFrom`, an earlier backup in the same folder, each attachment it
 * holds at the same id, size and checksum is hard-linked from it instead of
 * copied: attachment files are named by id and never change, so seven
 * backups take about the room of one plus what changed. Each linked file is
 * checked against that backup's checksum, and one that differs is copied
 * afresh, so a damaged older copy is not carried on. Where links cannot be
 * made (another disk, FAT, a share that refuses them) every file is copied.
 * Removing the older backup later leaves this one whole.
 *
 * With `encryption`, `out` is a new file instead of a folder: the backup is
 * captured and verified as usual beside it, sealed (`sealed.ts`), read back,
 * and only then published. The plain capture is removed with the rest of
 * the operation.
 */
export async function backupWorkspace(opts: {
  dataDir: string;
  out: string;
  encryption?: BackupEncryption;
  linkFrom?: string;
}): Promise<BackupManifest> {
  const dataDir = resolve(opts.dataDir);
  const out = resolve(opts.out);
  await separateDirectories(dataDir, out);
  const source = join(dataDir, DATABASE);
  if (!existsSync(source)) throw new Error(`No workspace database at ${source}`);
  const destination = opts.encryption ? freeFileName : emptyDestination;
  await destination(out);
  const parent = await canonical(dirname(out));
  await mkdir(parent, { recursive: true, mode: PRIVATE_DIR_MODE });
  const canonicalSource = await canonical(dataDir);
  await discardInterruptedCaptures(parent, canonicalSource);
  // Reconciliation may have restored the original empty destination.
  const preserveEmpty = await destination(out);
  const id = randomUUID();
  const operation = join(parent, `${CAPTURE_PREFIX}${id}`);
  const staged = join(operation, "capture");
  await mkdir(operation, { mode: PRIVATE_DIR_MODE });
  let hold: WorkspaceHold | undefined;
  let removedEmpty = false;
  let published = false;
  let failure: unknown;
  try {
    hold = holdFolder(operation, "a backup");
    await writeFile(
      join(operation, CAPTURE_RECORD),
      JSON.stringify({
        kind: "ownbase.backup-capture",
        version: 1,
        id,
        dataDir: canonicalSource,
        out: join(parent, relative(dirname(out), out)),
        preserveEmpty,
      }),
      { flag: "wx" },
    );
    // A sealed backup is one new file: nothing in it can be a link. Only a
    // backup beside this one is linked from, never the workspace itself.
    const from = opts.linkFrom && !opts.encryption ? await canonical(opts.linkFrom) : undefined;
    const linkFrom =
      from && dirname(from) === parent && !contains(canonicalSource, from) ? from : undefined;
    const manifest = await captureWorkspace(dataDir, staged, linkFrom);
    let ready = staged;
    if (opts.encryption) {
      ready = join(operation, "sealed");
      await sealBackup(staged, ready, manifest.createdAt, opts.encryption);
    }
    // Publication happens only after all bytes and references have passed verification.
    if (preserveEmpty) {
      await rmdir(out); // Refuses a directory someone populated while the copy ran.
      removedEmpty = true;
    } else if (existsSync(out)) {
      throw new Error(`${out} already exists. Choose a new directory for the backup.`);
    }
    await rename(ready, out);
    published = true;
    return manifest;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      hold?.release();
      if (removedEmpty && !published && !existsSync(out)) await mkdir(out);
      await rm(operation, { recursive: true, force: true });
    } catch (cleanupError) {
      if (failure !== undefined)
        throw new AggregateError(
          [failure, cleanupError],
          `${failure instanceof Error ? failure.message : String(failure)} The unfinished backup could not be removed. Check access to its destination before retrying.`,
          { cause: cleanupError },
        );
      // The published copy is verified. A leftover journal must not turn it
      // into an unsuccessful copy; the next capture reconciles the journal.
      process.emitWarning(
        "The backup finished, but its temporary operation record could not be removed.",
        { code: "backup_cleanup_failed" },
      );
    }
  }
}

/** The attachments an earlier backup lists, by name; none when its manifest does not read. */
async function earlierFiles(backup: string | undefined): Promise<Map<string, BackupEntry>> {
  if (!backup) return new Map();
  try {
    await regularFile(join(backup, MANIFEST));
    const parsed = manifestSchema.safeParse(
      JSON.parse(await readFile(join(backup, MANIFEST), "utf8")),
    );
    return new Map(parsed.success ? parsed.data.files.map((file) => [file.name, file]) : []);
  } catch {
    return new Map();
  }
}

/**
 * Link errors about one file only. Any other, whatever its code (FAT on
 * Windows says EISDIR, a share may say EIO), means this disk or share makes
 * no links, so the rest of the backup copies without trying each file.
 */
const ONE_FILE_LINK_ERRORS = new Set(["ENOENT", "EMLINK"]);

/** Whether `dir` takes hard links: a file is made there, linked and removed. */
async function linksWork(dir: string): Promise<boolean> {
  const probe = join(dir, `.ownbase-link-probe-${randomUUID()}`);
  try {
    await writeFile(probe, "", { flag: "wx", mode: PRIVATE_FILE_MODE });
    await link(probe, `${probe}-linked`);
    return true;
  } catch {
    return false;
  } finally {
    await rm(probe, { force: true }).catch(() => {});
    await rm(`${probe}-linked`, { force: true }).catch(() => {});
  }
}

/**
 * Bytes a backup would copy: the attachments in `files` (id to size) that
 * `linkFrom` does not already hold at that size, or all of them when the
 * folder it is in makes no links (FAT, exFAT, many shares), where every
 * file is copied. The database comes on top.
 */
export async function bytesToCopy(
  files: ReadonlyMap<string, number>,
  linkFrom: string | undefined,
  blobDir?: string,
): Promise<number> {
  const earlier =
    linkFrom && (await linksWork(dirname(linkFrom))) ? await earlierFiles(linkFrom) : new Map();
  let bytes = 0;
  for (const [id, size] of files) {
    if (earlier.get(id)?.bytes === size) continue;
    // One already missing or the wrong size is lost, not copied.
    if (blobDir && (await attachmentBytes(join(blobDir, id)).catch(() => size)) !== size) continue;
    bytes += size;
  }
  return bytes;
}

/** An earlier backup's file that resolves outside it, or into the workspace. */
class OutsideBackup extends Error {}

async function captureWorkspace(
  dataDir: string,
  out: string,
  linkFrom: string | undefined,
): Promise<BackupManifest> {
  await mkdir(join(out, FILES), { recursive: true, mode: PRIVATE_DIR_MODE });

  const db = new DatabaseSync(join(dataDir, DATABASE), { readOnly: true });
  try {
    db.prepare("VACUUM INTO ?").run(join(out, DATABASE));
  } finally {
    db.close();
  }

  const snapshot = new DatabaseSync(join(out, DATABASE), { readOnly: true });
  let details: ReturnType<typeof snapshotDetails>;
  try {
    details = snapshotDetails(snapshot);
  } finally {
    snapshot.close();
  }

  // Each attachment's outcome goes at its place in the snapshot's inventory, so
  // the manifest reads the same whichever finishes first.
  const outcomes = new Array<BackupEntry | { missing: number | null }>(details.files.length);
  const blobDir = join(dataDir, FILES);
  const earlier = await earlierFiles(linkFrom);
  let linking = earlier.size > 0;
  let linked = false;
  // Linked only from inside that earlier backup, never the live folder: a
  // `files` folder there that is a symlink or junction to the workspace's
  // would make this backup's copy the live attachment itself.
  const roots = linking
    ? await Promise.all([realpath(linkFrom!), canonical(dataDir)]).catch(() => null)
    : null;
  if (!roots) linking = false;
  const [linkRoot, live] = roots ?? ["", ""];
  const capture = async (index: number) => {
    const file = details.files[index]!;
    const name = entrySchema.shape.name.parse(file.id);
    const from = join(blobDir, name);
    const to = join(out, FILES, name);
    // The size first: a file already missing or the wrong size is lost, and
    // never linked from an earlier backup, which would hide that it is gone.
    const found = await attachmentBytes(from);
    if (found !== file.size) {
      outcomes[index] = { missing: found };
      return;
    }
    const before = linking ? earlier.get(name) : undefined;
    let entry: BackupEntry | null = null;
    if (before?.bytes === file.size) {
      const source = join(linkFrom!, FILES, name);
      try {
        await regularFile(source);
        const real = await realpath(source);
        if (!contains(linkRoot, real) || contains(live, real)) throw new OutsideBackup();
        try {
          await link(source, to);
          linked = true;
        } catch (error) {
          if (!ONE_FILE_LINK_ERRORS.has((error as NodeJS.ErrnoException).code ?? ""))
            linking = false;
          throw error;
        }
        entry = { ...(await checksum(to)), name };
        // Changed since that backup checked it: not carried on.
        if (entry.sha256 !== before.sha256 || entry.bytes !== before.bytes) {
          await rm(to, { force: true });
          entry = null;
        }
      } catch (error) {
        // An earlier backup reaching outside itself is not linked from again.
        if (error instanceof OutsideBackup) linking = false;
        await rm(to, { force: true });
        entry = null;
      }
    }
    if (!entry) {
      try {
        await copyFile(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        outcomes[index] = { missing: null };
        return;
      }
      entry = { ...(await checksum(to)), name };
    }
    // Checked as copied: a file that changed size on the way is not kept as whole.
    if (entry.bytes !== file.size) {
      await rm(to, { force: true });
      outcomes[index] = { missing: entry.bytes };
      return;
    }
    outcomes[index] = entry;
  };
  // One at a time until a first link is made: a disk that makes none is asked
  // once, not by several files together.
  const waiting = new Set(details.files.keys());
  for (const index of waiting) {
    if (!linking || linked) break;
    const file = details.files[index]!;
    if (earlier.get(file.id)?.bytes !== file.size) continue;
    waiting.delete(index);
    await capture(index);
  }
  await sideBySide([...waiting], (index) => details.files[index]!.size, capture);

  const files: BackupEntry[] = [];
  const missing = new Map<string, { bytes: number; foundBytes: number | null }>();
  details.files.forEach((file, index) => {
    const outcome = outcomes[index]!;
    if ("missing" in outcome)
      missing.set(file.id, { bytes: file.size, foundBytes: outcome.missing });
    else files.push(outcome);
  });
  let lost: LostAttachment[] = [];
  if (missing.size > 0) {
    const copy = new DatabaseSync(join(out, DATABASE), { readOnly: true });
    try {
      lost = attachmentPlaces(copy, [...missing.keys()]).map(({ id, uploader: _, ...place }) => ({
        name: id,
        ...place,
        ...missing.get(id)!,
      }));
    } finally {
      copy.close();
    }
  }

  const manifest: BackupManifest = {
    format: 1,
    createdAt: Date.now(),
    serverVersion: SERVER_VERSION,
    schemaVersion: details.schemaVersion,
    workspaceName: details.workspaceName,
    counts: details.counts,
    database: { ...(await checksum(join(out, DATABASE))), name: DATABASE },
    files,
    ...(lost.length > 0 ? { lost } : {}),
  };
  await writeFile(join(out, MANIFEST), JSON.stringify(manifest, null, 2));
  return verifyBackup(out);
}

/** Reads and checks a backup without touching any workspace. */
export async function verifyBackup(backupDir: string): Promise<BackupManifest> {
  const dir = resolve(backupDir);
  let raw: unknown;
  try {
    await regularFile(join(dir, MANIFEST));
    raw = JSON.parse(await readFile(join(dir, MANIFEST), "utf8"));
  } catch {
    throw new Error(`${dir} is not a backup. OwnBase found no ${MANIFEST} it could read there.`);
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Backup manifest is invalid or uses an unsupported format.");
  const manifest = parsed.data as BackupManifest;
  const lost = manifest.lost ?? [];
  const named = [...manifest.files, ...lost].map((entry) => entry.name.toLowerCase());
  if (new Set(named).size !== named.length) {
    throw new Error("Backup manifest contains duplicate attachment names.");
  }
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `A newer version of OwnBase made this backup. It uses schema ${manifest.schemaVersion}, and this version reads up to ${SCHEMA_VERSION}. Update OwnBase before restoring it.`,
    );
  }
  await sideBySide([manifest.database, ...manifest.files], bytesOf, async (entry) => {
    const path = entry === manifest.database ? join(dir, DATABASE) : join(dir, FILES, entry.name);
    if (!existsSync(path)) throw new Error(`This backup is incomplete. ${entry.name} is missing.`);
    await regularFile(path);
    // Reject a files directory redirected through a symlink or junction as well.
    if (!contains(await realpath(dir), await realpath(path)))
      throw new Error("Backup file escapes its directory.");
    const actual = await checksum(path);
    if (actual.sha256 !== entry.sha256 || actual.bytes !== entry.bytes) {
      throw new Error(`This backup is damaged. ${entry.name} does not match its checksum.`);
    }
  });

  // Read the copy itself, not just its bytes: a file can hash correctly and
  // still be a database this build would refuse to open.
  const db = new DatabaseSync(join(dir, DATABASE), { readOnly: true });
  try {
    const integrity = db.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
    if (integrity.integrity_check !== "ok") {
      throw new Error(`Backup database fails its integrity check: ${integrity.integrity_check}`);
    }
    const actual = snapshotDetails(db);
    if (
      actual.schemaVersion !== manifest.schemaVersion ||
      actual.workspaceName !== manifest.workspaceName
    ) {
      throw new Error("Backup database schema or workspace name does not match its manifest.");
    }
    if (db.prepare("PRAGMA foreign_key_check").all().length > 0)
      throw new Error("Backup database has broken references.");
    for (const table of COUNTED) {
      const expected = manifest.counts[table];
      if (actual.counts[table] !== expected) {
        throw new Error(
          `Backup database holds ${actual.counts[table]} ${table}, but its manifest claims ${expected}.`,
        );
      }
    }
    const inventory = new Map(manifest.files.map((entry) => [entry.name, entry]));
    // Listed as lost when taken: expected to be absent, so not damage. A
    // listed file must still be one the database has, at the size it has.
    const expectedMissing = new Map(lost.map((entry) => [entry.name, entry]));
    for (const file of actual.files) {
      if (inventory.get(file.id)?.bytes === file.size) continue;
      if (expectedMissing.get(file.id)?.bytes === file.size) {
        expectedMissing.delete(file.id);
        continue;
      }
      throw new Error(
        `This backup is incomplete. The attachment ${file.id} is missing or has the wrong size.`,
      );
    }
    if (expectedMissing.size > 0)
      throw new Error("Backup manifest lists lost attachments its database does not have.");
  } finally {
    db.close();
  }
  return manifest;
}

/** What a backup reaches or sets off outside itself once it is started. */
export interface BackupInventory {
  /** Each place apps are sent something, with what goes there. */
  appAddresses: { origin: string; uses: ("events" | "commands" | "buttons")[] }[];
  /** Messages waiting to be posted, and when the earliest is due. */
  scheduled: { waiting: number; earliestAt: number | null };
  /** App events accepted but not yet delivered. */
  undeliveredEvents: number;
  /** Sign-ins a restored copy accepts, including any ended after the backup. */
  sessions: number;
}

/**
 * Lists what starting this backup would reach or set off outside it. Call it
 * on a backup `verifyBackup` has passed. It opens the database read-only, and
 * reads a backup from an older schema as it is, without upgrading it.
 */
export function inventoryBackup(backupDir: string, now = Date.now()): BackupInventory {
  const db = new DatabaseSync(join(resolve(backupDir), DATABASE), { readOnly: true });
  try {
    const columns = (table: string) =>
      new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
      );
    const apps = columns("apps");
    const subscriptions = columns("event_subscriptions");
    const commands = columns("slash_commands");
    const queue = columns("scheduled_messages");
    const sessions = columns("sessions");
    const deliveries = columns("event_deliveries");

    const targets = [
      subscriptions.has("url") && `SELECT url, 'events' AS use FROM event_subscriptions`,
      commands.has("url") && `SELECT url, 'commands' AS use FROM slash_commands`,
      apps.has("interactivity_url") &&
        `SELECT interactivity_url AS url, 'buttons' AS use FROM apps WHERE interactivity_url != ''`,
    ].flatMap((sql) =>
      sql
        ? (db.prepare(sql).all() as { url: string; use: "events" | "commands" | "buttons" }[])
        : [],
    );
    const byOrigin = new Map<string, Set<"events" | "commands" | "buttons">>();
    for (const { url, use } of targets) {
      let origin: string;
      try {
        origin = new URL(url).origin;
      } catch {
        origin = url;
      }
      byOrigin.set(origin, (byOrigin.get(origin) ?? new Set()).add(use));
    }
    // Before v11 a scheduled message was deleted once sent, so every row waits.
    const scheduled = db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(send_at) AS earliest FROM scheduled_messages
         ${queue.has("status") ? "WHERE status IN ('queued', 'held')" : ""}`,
      )
      .get() as { n: number; earliest: number | null };
    const undeliveredEvents = deliveries.has("failed_at")
      ? (
          db
            .prepare("SELECT COUNT(*) AS n FROM event_deliveries WHERE failed_at IS NULL")
            .get() as { n: number }
        ).n
      : 0;
    // Before v12 sessions had no expiry. That upgrade gives each one 30 days
    // from when it was last seen, so count them the way it will.
    const liveSessions = db
      .prepare(
        `SELECT COUNT(*) AS n FROM sessions WHERE ${
          sessions.has("expires_at") ? "expires_at" : "last_seen_at + 2592000000"
        } > ?`,
      )
      .get(now) as { n: number };
    return {
      appAddresses: [...byOrigin]
        .map(([origin, uses]) => ({ origin, uses: [...uses].sort() }))
        .sort((a, b) => a.origin.localeCompare(b.origin)),
      scheduled: { waiting: scheduled.n, earliestAt: scheduled.earliest },
      undeliveredEvents,
      sessions: liveSessions.n,
    };
  } finally {
    db.close();
  }
}

/**
 * Replaces `dataDir` with the contents of a backup.
 *
 * The backup is verified and staged beside the target first, so a damaged or
 * incompatible one is rejected while the existing workspace is still intact.
 * Whatever was there is moved aside rather than deleted — an operator who
 * restores the wrong backup should be able to undo it.
 */
export async function restoreWorkspace(opts: {
  backupDir: string;
  dataDir: string;
}): Promise<{ manifest: BackupManifest; supersededDir: string | null }> {
  const dataDir = resolve(opts.dataDir);
  const source = resolve(opts.backupDir);
  await separateDirectories(dataDir, source);
  const manifest = await verifyBackup(source);
  await mkdir(dirname(dataDir), { recursive: true });
  // Nothing else may take this path until the restored copy is in it. A server
  // that started on it between the two renames below would make itself a new
  // workspace there, and the restore could neither finish nor put the original
  // back.
  const path = holdWorkspacePath(dataDir);
  // Everything from here on is inside the try, the staging folder's creation
  // too: whatever fails once the workspace is held must let go of it before
  // the failure is reported, or this process could not restore or serve it
  // again until it exits.
  let hold: WorkspaceHold | null = null;
  let staged: string | null = null;
  let supersededDir: string | null = null;
  try {
    // A workspace something still has open cannot be replaced: the server
    // would go on writing to the copy moved aside, or on Windows stop the
    // move. The folder is held while the backup is staged and let go just
    // before the swap, since on Windows a folder with an open file in it
    // cannot be renamed. The path stays held through the swap.
    hold = existsSync(dataDir) ? holdFolder(dataDir, "a restore") : null;
    staged = await mkdtemp(`${dataDir}.restoring-`);
    await mkdir(join(staged, FILES));
    await copyFile(join(source, DATABASE), join(staged, DATABASE));
    const attachments = join(staged, FILES);
    await sideBySide(manifest.files, bytesOf, (entry) =>
      copyFile(join(source, FILES, entry.name), join(attachments, entry.name)),
    );
    await writeFile(join(staged, MANIFEST), JSON.stringify(manifest, null, 2));
    // Check the bytes we will install, not only the source before copying.
    await verifyBackup(staged);
    hold?.release();
    if (existsSync(dataDir)) {
      supersededDir = `${dataDir}.superseded-${Date.now()}`;
      await rename(dataDir, supersededDir);
    }
    await rename(staged, dataDir);
  } catch (err) {
    hold?.release();
    try {
      // Put the original back before reporting, so a failed swap changes nothing.
      if (supersededDir && !existsSync(dataDir)) await rename(supersededDir, dataDir);
    } finally {
      path.release();
    }
    if (staged) {
      try {
        await rm(staged, { recursive: true, force: true });
      } catch {
        // A staging folder left behind costs disk; the error worth reporting
        // is the one that stopped the restore.
      }
    }
    throw err;
  }
  path.release();
  return { manifest, supersededDir };
}
