import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDb, openDbAtVersion } from "../src/db.js";
import { PREVIEW_JOIN } from "../src/files/store.js";
import { REACTIONS_SHOWN } from "../src/search/store.js";

/**
 * Which index SQLite reads a query through, checked on a database with the
 * shape that exposed the problem: an old thread, then many newer messages in
 * the same channel. No ANALYZE, as the server never runs it. The timings behind
 * these are in scripts/measure-thread-index.mts.
 */
let db: DatabaseSync;

function plan(sql: string, ...params: (string | number)[]): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
    .map((row) => row.detail)
    .join("; ");
}

function seed(target: DatabaseSync) {
  target.exec(`
    INSERT INTO users (id, handle, display_name, password_hash, salt, created_at)
      VALUES ('U1', 'owner', 'Owner', '', '', 0);
    INSERT INTO channels (id, type, name, creator_id, created_at)
      VALUES ('C1', 'public', 'general', 'U1', 0);
  `);
  const insert = target.prepare(
    `INSERT INTO messages (id, channel_id, user_id, text, thread_root_id, created_at)
     VALUES (?, 'C1', 'U1', 'hello', ?, 0)`,
  );
  target.exec("BEGIN");
  insert.run("M0000", null);
  for (let i = 1; i <= 20; i++) insert.run(`M${String(i).padStart(4, "0")}`, "M0000");
  for (let i = 21; i < 2000; i++) insert.run(`M${String(i).padStart(4, "0")}`, null);
  target.exec("COMMIT");
}

beforeEach(() => {
  db = openDb(":memory:");
  seed(db);
});

afterEach(() => db.close());

describe("reading a thread's pages", () => {
  it("goes through (thread_root_id, id), not past every newer message in the channel", () => {
    const newest = plan(
      `SELECT * FROM messages WHERE channel_id = ? AND thread_root_id = ? AND deleted_at IS NULL
       ORDER BY id DESC LIMIT 30`,
      "C1",
      "M0000",
    );
    expect(newest).toContain("idx_messages_thread_page");
    expect(newest).not.toContain("idx_messages_channel");
    // Ordered by the index itself, so nothing is sorted afterwards.
    expect(newest).not.toContain("TEMP B-TREE");

    const hasMore = plan(
      `SELECT 1 FROM messages WHERE channel_id = ? AND thread_root_id = ? AND deleted_at IS NULL
       AND id > ? LIMIT 1`,
      "C1",
      "M0000",
      "M0010",
    );
    expect(hasMore).toContain("idx_messages_thread_page");
  });

  it("still answers what the single-column index used to", () => {
    // Reply counts for a page of roots, and whether a root has replies.
    expect(
      plan(
        `SELECT thread_root_id, COUNT(*) c FROM messages
         WHERE thread_root_id IN (?, ?) AND deleted_at IS NULL GROUP BY thread_root_id`,
        "M0000",
        "M0021",
      ),
    ).toContain("idx_messages_thread_page");
    expect(
      plan(
        `SELECT m.id FROM messages m WHERE m.id = ? AND EXISTS (
           SELECT 1 FROM messages r WHERE r.thread_root_id = m.id AND r.deleted_at IS NULL)`,
        "M0000",
      ),
    ).toContain("idx_messages_thread_page");
  });

  it("replaces the old index when a workspace is upgraded, keeping its messages", () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-query-plans-"));
    try {
      const file = join(dir, "workspace.db");
      const older = openDbAtVersion(file, 27);
      seed(older);
      older.close();

      const upgraded = openDb(file, undefined, { backupBeforeUpgrade: false });
      try {
        const names = (
          upgraded
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'",
            )
            .all() as { name: string }[]
        ).map((row) => row.name);
        expect(names).toContain("idx_messages_thread_page");
        expect(names).not.toContain("idx_messages_thread");
        expect(upgraded.prepare("SELECT COUNT(*) AS n FROM messages").get()).toMatchObject({
          n: 2000,
        });
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("app events waiting to be delivered", () => {
  it("are labelled with the message they carry when a workspace is upgraded, and found by it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-query-plans-"));
    try {
      const file = join(dir, "workspace.db");
      const older = openDbAtVersion(file, 28);
      // The rows alone are what the upgrade reads; what they point at is not.
      older.exec("PRAGMA foreign_keys = OFF");
      const queue = older.prepare(
        `INSERT INTO event_deliveries (id, subscription_id, event_seq, body, next_attempt_at, created_at)
         VALUES (?, 'S1', ?, ?, 0, 0)`,
      );
      const body = (type: string, event: object) =>
        JSON.stringify({ type: "event_callback", event, ownbase: { type, seq: 1 } });
      queue.run("D1", 1, body("message.created", { type: "message", text: "hi", ts: "M1" }));
      queue.run(
        "D2",
        2,
        body("message.updated", { subtype: "message_changed", ts: "M1", message: { text: "hey" } }),
      );
      queue.run("D3", 3, body("message.deleted", { subtype: "message_deleted", deleted_ts: "M1" }));
      queue.run("D4", 4, body("reaction.added", { item: { ts: "M1" } }));
      queue.run("D5", 5, "not json at all");
      older.close();

      const upgraded = openDb(file, undefined, { backupBeforeUpgrade: false });
      try {
        expect(
          upgraded.prepare("SELECT id, message_id FROM event_deliveries ORDER BY id").all(),
        ).toEqual([
          { id: "D1", message_id: "M1" },
          { id: "D2", message_id: "M1" },
          { id: "D3", message_id: "M1" },
          // Nothing a message said is in a reaction, so it needs no finding.
          { id: "D4", message_id: null },
          { id: "D5", message_id: null },
        ]);
        const lookup = (
          upgraded
            .prepare(
              "EXPLAIN QUERY PLAN SELECT id, body FROM event_deliveries WHERE message_id = ?",
            )
            .all("M1") as { detail: string }[]
        )
          .map((row) => row.detail)
          .join("; ");
        expect(lookup).toContain("idx_event_deliveries_message");
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("deleting messages", () => {
  /**
   * Every column that points at messages(id), with the index SQLite can read
   * it through when a message is deleted: one whose first column it is, and
   * not partial. Without one, each deleted message scans the whole table
   * (sqlite.org/foreignkeys.html), and a retention pass holds the event loop
   * for seconds. scripts/measure-stall.mts times it.
   */
  it("finds the rows that point at a message through an index, in every table", () => {
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
    ).map((row) => row.name);
    const unindexed: string[] = [];
    for (const table of tables) {
      const keys = db.prepare(`PRAGMA foreign_key_list("${table}")`).all() as {
        table: string;
        from: string;
        seq: number;
      }[];
      for (const key of keys.filter((k) => k.table === "messages" && k.seq === 0)) {
        const indexes = db.prepare(`PRAGMA index_list("${table}")`).all() as {
          name: string;
          partial: number;
        }[];
        const covered = indexes.some((index) => {
          if (index.partial) return false;
          const first = db.prepare(`PRAGMA index_info("${index.name}")`).get() as
            | { name: string }
            | undefined;
          return first?.name === key.from;
        });
        if (!covered) unindexed.push(`${table}.${key.from}`);
      }
    }
    expect(unindexed).toEqual([]);
  });

  it("looks pins up by message when it shows a page", () => {
    expect(plan("SELECT message_id FROM pins WHERE message_id IN (?, ?)", "M1", "M2")).toContain(
      "idx_pins_message",
    );
  });
});

describe("reading by event seq", () => {
  // The planner picks an index by its shape, not by row counts (there is no
  // ANALYZE): before (channel_id, seq) these walked every message in the channel.
  it("reads only the messages between two seqs when a read passes thread copies", () => {
    const copies = plan(
      `SELECT thread_root_id AS id FROM messages
       WHERE channel_id = ? AND broadcast = 1 AND thread_root_id IS NOT NULL
         AND deleted_at IS NULL AND seq > ? AND seq <= ?`,
      "C1",
      100,
      150,
    );
    expect(copies).toContain("idx_messages_channel_seq (channel_id=? AND seq>? AND seq<?)");
  });

  it("finds the first unread through seq, keeping id order for shared channels", () => {
    const first = plan(
      `SELECT id FROM messages
       WHERE channel_id = ? AND (thread_root_id IS NULL OR broadcast = 1) AND deleted_at IS NULL
         AND seq > ? AND user_id != ?
       ORDER BY id ASC LIMIT 1`,
      "C1",
      100,
      "U2",
    );
    expect(first).toContain("idx_messages_channel_seq (channel_id=? AND seq>?)");
  });

  it("finds the message marked unread by its seq", () => {
    expect(
      plan(
        `SELECT 1 FROM messages WHERE channel_id = ? AND seq = ? AND seq > 0
         AND (thread_root_id IS NULL OR broadcast = 1) AND deleted_at IS NULL LIMIT 1`,
        "C1",
        120,
      ),
    ).toContain("idx_messages_channel_seq (channel_id=? AND seq=?)");
  });
});

describe("Activity's reactions", () => {
  it("walks one account's reactions newest first through its index, not every reaction", () => {
    const window = plan(
      `SELECT r.message_id, r.emoji, r.created_at FROM ${REACTIONS_SHOWN}
       ORDER BY r.created_at DESC LIMIT 2000`,
      "U1",
    );
    expect(window).toContain("idx_reactions_author");
    expect(window).not.toContain("TEMP B-TREE");
    const unseen = plan(
      `SELECT 1 FROM ${REACTIONS_SHOWN} AND r.created_at > ? GROUP BY r.message_id, r.emoji`,
      "U1",
      0,
    );
    expect(unseen).toContain("idx_reactions_author");
  });
});

describe("one person's sessions and uploads", () => {
  it("lists, revokes and ends a person's sessions through idx_sessions_user", () => {
    const devices = plan(
      `SELECT id, created_at, last_seen_at, expires_at, user_agent FROM sessions
       WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`,
      "U1",
      0,
    );
    expect(devices).toContain("idx_sessions_user (user_id=?)");
    expect(devices).not.toContain("SCAN sessions");
    for (const sql of [
      "SELECT token_hash FROM sessions WHERE user_id = ? AND token_hash != ?",
      "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
    ])
      expect(plan(sql, "U1", "T1")).toContain("idx_sessions_user (user_id=?)");
    const signOutEverywhere = plan("DELETE FROM sessions WHERE user_id = ?", "U1");
    expect(signOutEverywhere).toContain("idx_sessions_user (user_id=?)");
    expect(signOutEverywhere).not.toContain("SCAN sessions");
  });

  it("counts and lists a person's uploads through idx_files_user", () => {
    const totals = plan(
      `SELECT COUNT(*) AS count, COALESCE(SUM(f.size + COALESCE(p.size, 0)), 0) AS bytes
       FROM files f JOIN messages m ON m.id = f.message_id ${PREVIEW_JOIN}
       WHERE f.user_id = ? AND m.deleted_at IS NULL`,
      "U1",
    );
    expect(totals).toContain("SEARCH f USING INDEX idx_files_user (user_id=?)");
    expect(totals).not.toContain("SCAN f");
    const largest = plan(
      `SELECT f.id, m.channel_id FROM files f
       JOIN messages m ON m.id = f.message_id
       JOIN channels c ON c.id = m.channel_id
       ${PREVIEW_JOIN}
       WHERE f.user_id = ? AND m.deleted_at IS NULL AND (c.type = 'public' OR EXISTS (
         SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = ?))
       ORDER BY f.size DESC, f.id DESC LIMIT ?`,
      "U1",
      "U1",
      20,
    );
    expect(largest).toContain("SEARCH f USING INDEX idx_files_user (user_id=?)");
    expect(largest).not.toContain("SCAN f");
  });

  it("finds rows pointing at a user being deleted without scanning either table", () => {
    expect(plan("SELECT 1 FROM sessions WHERE user_id = ?", "U1")).toContain("idx_sessions_user");
    expect(plan("SELECT 1 FROM files WHERE user_id = ?", "U1")).toContain("idx_files_user");
  });

  it("gets both indexes when a workspace is upgraded", () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-query-plans-"));
    try {
      const file = join(dir, "workspace.db");
      openDbAtVersion(file, 79).close();
      const upgraded = openDb(file, undefined, { backupBeforeUpgrade: false });
      try {
        const names = (
          upgraded
            .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_user'")
            .all() as { name: string }[]
        ).map((row) => row.name);
        expect(names).toEqual(expect.arrayContaining(["idx_sessions_user", "idx_files_user"]));
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
