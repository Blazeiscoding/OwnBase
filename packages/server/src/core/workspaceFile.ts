import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { MetaRows } from "./settings.js";

/**
 * The workspace's database file and its `meta` rows, with nothing but Node
 * behind them: a backup job loads this, and stays clear of the server's graph.
 */

/** The file in a workspace's folder that holds everything but its attachments. */
export const WORKSPACE_DATABASE = "workspace.db";

export function workspaceDatabase(dataDir: string): string {
  return join(dataDir, WORKSPACE_DATABASE);
}

/**
 * The file beside the database that names the event log its seqs count. It is
 * not in the database, and no backup holds it, so a restored workspace, whose
 * seqs go on from where the backup was taken, gets a new one when it starts.
 */
const EVENT_LOG_ID = "event-log-id";

/**
 * The id of a workspace's event log, made when there is none. A client that
 * knew another one starts over from a whole snapshot: its seqs may name other
 * events here. `mayHaveLost` says the last run's newest commits may be gone
 * (Faster database writes, after a power cut), which takes a new id too.
 */
export function eventLogId(dataDir: string, mayHaveLost: boolean): string {
  const made = randomUUID();
  if (dataDir === ":memory:") return made;
  const path = join(dataDir, EVENT_LOG_ID);
  if (!mayHaveLost) {
    try {
      const kept = readFileSync(path, "utf8").trim();
      if (/^[0-9a-f-]{36}$/.test(kept)) return kept;
    } catch {
      // None yet, or none that can be read: a new one costs only snapshots.
    }
  }
  try {
    writeFileSync(path, made, { flush: true });
  } catch {
    // A full disk keeps no server from starting. The next start makes another.
  }
  return made;
}

/** The `meta` row the workspace's name is kept in (`SETTINGS.workspaceName`). */
export const WORKSPACE_NAME_ROW = "workspace_name";

/** A database's `meta` rows, read and written directly, with no store around them. */
export function metaRows(db: DatabaseSync): MetaRows {
  return {
    getMeta: (key) =>
      (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)
        ?.value ?? null,
    setMeta: (key, value) => {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },
    deleteMeta: (key) => {
      db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    },
    listMeta: (prefix) =>
      db
        .prepare("SELECT key, value FROM meta WHERE substr(key, 1, ?) = ? ORDER BY key")
        .all(prefix.length, prefix) as { key: string; value: string }[],
  };
}
