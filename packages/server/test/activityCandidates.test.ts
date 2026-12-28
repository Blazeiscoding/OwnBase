import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NAMES_ME, NOT_BLOCKED, UNREAD } from "../src/core/sqlRules.js";
import { openDb } from "../src/db.js";
import { Store } from "../src/store.js";

/**
 * Activity's Unread, Threads and Mentions lists start from the messages that
 * could be on them rather than every message in every channel. Whatever a
 * workspace holds, they list exactly what walking every message under the same
 * rule does.
 */

const MODES = ["unread", "threads", "mentions"] as const;
type Mode = (typeof MODES)[number];

/** The lists as they were found before: every message in each channel, through the rule. */
function walkEveryMessage(
  db: DatabaseSync,
  userId: string,
  mode: Mode,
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
  } else if (mode === "mentions") {
    conditions.push(
      `EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND ${NAMES_ME})`,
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

/**
 * A small, fixed sequence of numbers, so a failure can be run again as it was.
 * `Math.imul` keeps the low bits a plain product rounds away: without it
 * nearly every pick of 2 or 8 was 0.
 */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    // The high bits, since the low ones repeat after a few picks.
    return (state >>> 12) % below;
  };
}

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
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
    // Up to two, so that one message can name both a person and the room.
    for (let names = pick(4); names > 1; names--)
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
    for (let i = 0; i < 40; i++)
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

/**
 * How many messages in a workspace, over everyone in it, put each part of the
 * Mentions rule to work. A list compared with none of them proves little.
 */
function mentionCases(db: DatabaseSync): Record<string, number> {
  const named = `FROM channel_members cm JOIN channels c ON c.id = cm.channel_id
    JOIN messages m ON m.channel_id = c.id
    WHERE m.user_id != cm.user_id AND m.deleted_at IS NULL`;
  const byName =
    "EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = cm.user_id)";
  const byRoom =
    "EXISTS (SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = '!')";
  const cases = {
    roomOnly: `c.type != 'dm' AND ${byRoom} AND NOT ${byName}`,
    nameAndRoom: `c.type != 'dm' AND ${byRoom} AND ${byName}`,
    roomInDm: `c.type = 'dm' AND ${byRoom} AND NOT ${byName}`,
    blockedAuthor: `${byName} AND NOT ${NOT_BLOCKED}`,
    deletedStarter: `${byName} AND EXISTS (
      SELECT 1 FROM messages root WHERE root.id = m.thread_root_id AND root.deleted_at IS NOT NULL)`,
  };
  return Object.fromEntries(
    Object.entries(cases).map(([name, rule]) => [
      name,
      (db.prepare(`SELECT COUNT(*) AS n ${named} AND ${rule}`).get() as { n: number }).n,
    ]),
  );
}

describe("Activity's Unread, Threads and Mentions lists", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  afterEach(() => db.close());

  it.each(SEEDS)("list what walking every message lists, in workspace %i", (seed) => {
    fill(db, seed);
    const store = new Store(db);
    const listed = { unread: 0, threads: 0, mentions: 0 };
    for (const person of PEOPLE)
      for (const mode of MODES) {
        const all = walkEveryMessage(db, person, mode, { limit: 1000 });
        listed[mode] += all.length;
        expect(
          store.search.activity(person, { mode, limit: 1000 }).map((m) => m.id),
          `${person} ${mode}`,
        ).toEqual(all);
        // And page by page, to the end.
        const paged: string[] = [];
        for (;;) {
          const page = store.search
            .activity(person, { mode, cursor: paged.at(-1), limit: 7 })
            .map((m) => m.id);
          paged.push(...page);
          if (page.length < 7) break;
        }
        expect(paged, `${person} ${mode}, page by page`).toEqual(all);
      }
    // Each workspace has something on every list to compare.
    for (const mode of MODES) expect(listed[mode], mode).toBeGreaterThan(0);
  });

  it("are compared on workspaces that hold every kind of mention", () => {
    const met: Record<string, number> = {};
    for (const seed of SEEDS) {
      const workspace = openDb(":memory:");
      fill(workspace, seed);
      for (const [name, n] of Object.entries(mentionCases(workspace)))
        met[name] = (met[name] ?? 0) + n;
      workspace.close();
    }
    expect(Object.keys(met)).toHaveLength(5);
    for (const [name, n] of Object.entries(met)) expect(n, name).toBeGreaterThan(10);
  });

  it.each(["unread", "mentions"] as const)(
    "opens %s newest first and stops at a full page, with no sort of what it opened",
    (mode) => {
      const store = new Store(db);
      const plans: string[] = [];
      const prepare = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        const statement = prepare(sql);
        if (!sql.includes("SELECT m.*")) return statement;
        const all = statement.all.bind(statement);
        statement.all = ((...params: string[]) => {
          const steps = prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[];
          plans.push(steps.map((step) => step.detail).join("; "));
          return all(...params);
        }) as typeof statement.all;
        return statement;
      }) as typeof db.prepare;
      for (const cursor of [undefined, "M1"])
        store.search.activity("U1", { mode, cursor, limit: 31 });
      expect(plans).toHaveLength(2);
      // The ids are sorted before any message is opened. A sort as the last
      // step means every message that could be on the list was opened first.
      for (const plan of plans) expect(plan).not.toMatch(/USE TEMP B-TREE FOR (ORDER|GROUP) BY$/);
    },
  );
});
