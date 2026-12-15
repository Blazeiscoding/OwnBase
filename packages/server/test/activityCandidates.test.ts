import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NAMES_ME, NOT_BLOCKED, UNREAD } from "../src/core/sqlRules.js";
import { openDb } from "../src/db.js";
import { Store } from "../src/store.js";

/**
 * Activity's Unread and Threads lists start from the messages that could be on
 * them rather than every message in every channel. Whatever a workspace holds,
 * they list exactly what walking every message under the same rule does.
 */

/** The lists as they were found before: every message in each channel, through the rule. */
function walkEveryMessage(
  db: DatabaseSync,
  userId: string,
  mode: "unread" | "threads",
  opts: { cursor?: string; limit: number },
): string[] {
  const conditions = ["cm.user_id = ?", "m.user_id != ?", "m.deleted_at IS NULL", NOT_BLOCKED];
  const params: (string | number)[] = [userId, userId];
  if (mode === "unread") {
    conditions.push(
      UNREAD,
      `(m.thread_root_id IS NULL OR m.broadcast = 1 OR EXISTS (
        SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND ${NAMES_ME}
      ) OR EXISTS (
        SELECT 1 FROM thread_follows tf
        WHERE tf.user_id = cm.user_id AND tf.root_id = m.thread_root_id AND tf.following = 1))`,
    );
    params.push(userId);
  } else {
    conditions.push(
      UNREAD,
      `m.thread_root_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM thread_follows tf
        WHERE tf.user_id = cm.user_id AND tf.root_id = m.thread_root_id AND tf.following = 1)`,
    );
  }
  if (opts.cursor) {
    conditions.push("m.id < ?");
    params.push(opts.cursor);
  }
  conditions.push(
    "(m.thread_root_id IS NULL OR EXISTS (SELECT 1 FROM messages root WHERE root.id = m.thread_root_id AND root.deleted_at IS NULL))",
  );
  return (
    db
      .prepare(
        `SELECT m.id FROM messages m JOIN channels c ON c.id = m.channel_id
         JOIN channel_members cm ON cm.channel_id = c.id
         WHERE ${conditions.join(" AND ")} ORDER BY m.id DESC LIMIT ?`,
      )
      .all(...params, opts.limit) as { id: string }[]
  ).map((row) => row.id);
}

/** A small, fixed sequence of numbers, so a failure can be run again as it was. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state % below;
  };
}

const PEOPLE = ["U1", "U2", "U3", "U4", "U5"];
const CHANNELS = [
  ["C1", "public"],
  ["C2", "private"],
  ["D1", "dm"],
] as const;

function fill(db: DatabaseSync, seed: number) {
  const pick = numbers(seed);
  for (const id of PEOPLE)
    db.prepare(
      "INSERT INTO users (id, handle, display_name, password_hash, salt, created_at) VALUES (?, ?, ?, '', '', 0)",
    ).run(id, id.toLowerCase(), id);
  for (const [id, type] of CHANNELS)
    db.prepare(
      "INSERT INTO channels (id, type, name, creator_id, created_at) VALUES (?, ?, ?, 'U1', 0)",
    ).run(id, type, type === "dm" ? "" : id.toLowerCase());

  const messages: { id: string; channel: string; root: string | null }[] = [];
  for (let n = 1; n <= 300; n++) {
    const channel = CHANNELS[pick(CHANNELS.length)]![0];
    const roots = messages.filter((m) => m.channel === channel && m.root === null);
    const root = roots.length > 0 && pick(2) === 0 ? roots[pick(roots.length)]!.id : null;
    const id = `M${String(n).padStart(4, "0")}`;
    db.prepare(
      `INSERT INTO messages (id, channel_id, user_id, text, thread_root_id, seq, created_at, broadcast, deleted_at)
       VALUES (?, ?, ?, 'text', ?, ?, ?, ?, ?)`,
    ).run(
      id,
      channel,
      PEOPLE[pick(PEOPLE.length)]!,
      root,
      n,
      n,
      root && pick(3) === 0 ? 1 : 0,
      pick(15) === 0 ? n : null,
    );
    messages.push({ id, channel, root });
    if (pick(8) === 0)
      db.prepare(
        "INSERT OR IGNORE INTO message_mentions (message_id, channel_id, user_id) VALUES (?, ?, ?)",
      ).run(id, channel, pick(3) === 0 ? "!" : PEOPLE[pick(PEOPLE.length)]!);
  }

  for (const [channel] of CHANNELS)
    for (const person of PEOPLE)
      if (pick(5) !== 0)
        db.prepare(
          `INSERT INTO channel_members (channel_id, user_id, joined_at, last_read_seq, replies_read_seq)
           VALUES (?, ?, 0, ?, ?)`,
        ).run(channel, person, pick(320), pick(320));

  const roots = messages.filter((m) => m.root === null);
  for (const person of PEOPLE)
    for (let i = 0; i < 12; i++)
      db.prepare(
        `INSERT OR IGNORE INTO thread_follows (user_id, root_id, following, last_read_seq, revision, unread_hold)
         VALUES (?, ?, ?, ?, 1, ?)`,
      ).run(
        person,
        roots[pick(roots.length)]!.id,
        pick(3) === 0 ? 0 : 1,
        pick(320),
        // Held unread: past the channel's read cursor, so its replies sent to
        // the channel count again.
        pick(2) === 0 ? 150 + pick(170) : null,
      );

  for (const person of PEOPLE)
    if (pick(3) === 0) {
      const blocked = PEOPLE[pick(PEOPLE.length)]!;
      if (blocked !== person)
        db.prepare(
          "INSERT OR IGNORE INTO user_blocks (user_id, blocked_id, created_at) VALUES (?, ?, 0)",
        ).run(person, blocked);
    }
}

describe("Activity's Unread and Threads lists", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    "list what walking every message lists, in workspace %i",
    (seed) => {
      fill(db, seed);
      const store = new Store(db);
      let listed = 0;
      for (const person of PEOPLE)
        for (const mode of ["unread", "threads"] as const) {
          const all = walkEveryMessage(db, person, mode, { limit: 1000 });
          listed += all.length;
          expect(
            store.search.activity(person, { mode, limit: 1000 }).map((m) => m.id),
            `${person} ${mode}`,
          ).toEqual(all);
          // And page by page, from a cursor.
          const cursor = all[3];
          if (cursor)
            expect(
              store.search.activity(person, { mode, cursor, limit: 5 }).map((m) => m.id),
            ).toEqual(walkEveryMessage(db, person, mode, { cursor, limit: 5 }));
        }
      // Each workspace has something on the lists to compare.
      expect(listed).toBeGreaterThan(20);
    },
  );
});
