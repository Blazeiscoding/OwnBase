import type { Friendship, ID, NotifySchedule, Role, Timeout, User } from "@ownbase/protocol";
import { isAdministrator, keywordKey, RESERVED_HANDLES } from "@ownbase/protocol";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { countOf, oneOf, shape, type RowOf } from "../core/rows.js";
import { ulid } from "../ids.js";
import { REPEAT_STOPPED } from "../scheduled/store.js";
import type { Store } from "../store.js";

/** The words a `role` column holds. */
export const ROLES = {
  owner: true,
  admin: true,
  member: true,
  guest: true,
} as const satisfies Record<Role, true>;

/** A `users` row, as `SELECT *` (or `u.*`) reads it. */
export const userRow = shape({
  id: "text",
  handle: "text",
  display_name: "text",
  password_hash: "text",
  salt: "text",
  role: oneOf(ROLES),
  status_text: "text",
  status_emoji: "text",
  status_expires_at: "number?",
  is_bot: "number",
  deactivated: "number",
  dnd_until: "number?",
  created_at: "number",
  can_invite: "number",
  time_zone: "text?",
  away: "number",
  avatar_version: "text?",
  pronouns: "text?",
  title: "text?",
  about: "text?",
  remote_peer: "text?",
  remote_workspace: "text?",
});
export type UserRow = RowOf<typeof userRow.columns>;

const idRow = userRow.pick("id");
const canInviteRow = userRow.pick("can_invite");
const awayRow = userRow.pick("away");
const roleRow = userRow.pick("role");
const friendshipRow = shape({
  user_low: "text",
  user_high: "text",
  requested_by: "text",
  accepted: "number",
  created_at: "number",
});
const blockedRow = shape({ blocked_id: "text" });
const notifyScheduleRow = shape({ notify_schedule: "text?" });
const gettingStartedRow = shape({ getting_started_done: "number" });
const notifyEmailRow = shape({ notify_email: "number" });
const mailedMemberRow = shape({ user_id: "text", email: "text" });
const keywordRow = shape({ keyword: "text", added_at: "number" });
const userKeywordRow = shape({ user_id: "text", keyword: "text" });
const phoneRow = shape({ phone: "text?" });
const nextExpiryRow = shape({ next: "number?" });
const avatarRow = shape({ type: "text", bytes: "bytes", avatar_version: "text?" });
const lastSeenRow = shape({ user_id: "text", seen: "number" });
const timeoutRow = shape({ id: "text", timed_out_until: "number", timed_out_reason: "text?" });

const timeoutOf = (r: { timed_out_until: number; timed_out_reason: string | null }): Timeout => ({
  until: r.timed_out_until,
  ...(r.timed_out_reason ? { reason: r.timed_out_reason } : {}),
});

export function toUser(r: UserRow): User {
  return {
    id: r.id,
    handle: r.handle,
    displayName: r.display_name,
    role: r.role,
    statusText: r.status_text,
    statusEmoji: r.status_emoji,
    ...(r.status_expires_at != null ? { statusExpiresAt: r.status_expires_at } : {}),
    isBot: r.is_bot === 1,
    deactivated: r.deactivated === 1,
    dndUntil: r.dnd_until,
    createdAt: r.created_at,
    canInvite: mayInvite(r.role, r.is_bot, r.can_invite),
    ...(r.time_zone ? { timeZone: r.time_zone } : {}),
    ...(r.away === 1 ? { away: true as const } : {}),
    ...(r.avatar_version ? { avatarVersion: r.avatar_version } : {}),
    ...(r.pronouns ? { pronouns: r.pronouns } : {}),
    ...(r.title ? { title: r.title } : {}),
    ...(r.about ? { about: r.about } : {}),
    ...(r.remote_peer ? { remote: { workspace: r.remote_workspace ?? "" } } : {}),
  };
}

/**
 * The one rule for who may create invite codes, used for the flag clients see
 * and for the codes a creator has already handed out. An app never may.
 */
export function mayInvite(
  role: Role | null,
  isBot: number,
  canInvite: number | undefined | null,
): boolean {
  if (isBot === 1) return false;
  return isAdministrator(role) || canInvite === 1;
}

/**
 * How `users` has changed, per database, so the list of everyone can be kept
 * between reads. A write through this connection, by any store, counts
 * through triggers that last as long as the connection and are kept nowhere
 * on disk; a write through another one, a command run beside the server for
 * instance, moves SQLite's data_version.
 */
interface UsersVersion {
  writes: number;
  dataVersion: StatementSync;
}
const usersVersions = new WeakMap<DatabaseSync, UsersVersion>();

function usersVersion(db: DatabaseSync): string {
  let version = usersVersions.get(db);
  if (!version) {
    const counted: UsersVersion = { writes: 0, dataVersion: db.prepare("PRAGMA data_version") };
    db.function("ownbase_users_changed", () => {
      counted.writes++;
      return null;
    });
    for (const change of ["INSERT", "UPDATE", "DELETE"])
      db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS ownbase_users_${change.toLowerCase()}
         AFTER ${change} ON main.users BEGIN SELECT ownbase_users_changed(); END`,
      );
    usersVersions.set(db, counted);
    version = counted;
  }
  const { data_version } = version.dataVersion.get() as { data_version: number };
  return `${version.writes}:${data_version}`;
}

/** People: accounts as others see them, their profiles and pictures, friends and blocks. */
export class PeopleStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly store: Store,
  ) {}

  friends(userId: ID): Friendship[] {
    const rows = friendshipRow.all(
      this.db.prepare(
        `SELECT * FROM friendships WHERE user_low = ? OR user_high = ? ORDER BY created_at DESC`,
      ),
      userId,
      userId,
    );
    // A request from someone this account blocked waits unseen until they are unblocked (E12).
    const blocked = new Set(this.blockedIds(userId));
    return rows
      .map((r): Friendship => ({
        userId: r.user_low === userId ? r.user_high : r.user_low,
        status: r.accepted ? "accepted" : r.requested_by === userId ? "outgoing" : "incoming",
        createdAt: r.created_at,
      }))
      .filter((friend) => friend.status !== "incoming" || !blocked.has(friend.userId));
  }

  requestFriend(userId: ID, otherId: ID): void {
    const [low, high] = [userId, otherId].sort();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO friendships (user_low, user_high, requested_by, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(low!, high!, userId, Date.now());
    this.tellFriends(userId, otherId);
  }

  acceptFriend(userId: ID, otherId: ID): boolean {
    const [low, high] = [userId, otherId].sort();
    const accepted =
      this.db
        .prepare(
          `UPDATE friendships SET accepted = 1 WHERE user_low = ? AND user_high = ? AND requested_by = ?`,
        )
        .run(low!, high!, otherId).changes > 0;
    if (accepted) this.tellFriends(userId, otherId);
    return accepted;
  }

  /** Each account's devices hear its friends as they end up; nobody else does. */
  private tellFriends(...userIds: ID[]): void {
    for (const id of userIds)
      this.store.outbox.person(id, () => ({ type: "friends", friends: this.friends(id) }), {
        key: "friends",
      });
  }

  /** The hours this account allows notifications (K12), or null for always. */
  notifySchedule(userId: ID): NotifySchedule | null {
    const json = notifyScheduleRow.get(
      this.db.prepare("SELECT notify_schedule FROM users WHERE id = ?"),
      userId,
    )?.notify_schedule;
    return json ? (JSON.parse(json) as NotifySchedule) : null;
  }

  /** Only this account's own devices hear of a change. */
  setNotifySchedule(userId: ID, schedule: NotifySchedule | null): void {
    this.db
      .prepare("UPDATE users SET notify_schedule = ? WHERE id = ?")
      .run(schedule ? JSON.stringify(schedule) : null, userId);
    this.store.outbox.person(userId, { type: "notify.schedule", schedule });
  }

  /** Whether this account is mailed about direct messages and mentions it missed. */
  notifyEmail(userId: ID): boolean {
    return (
      notifyEmailRow.get(this.db.prepare("SELECT notify_email FROM users WHERE id = ?"), userId)
        ?.notify_email === 1
    );
  }

  /** Only this account's own devices hear of a change. */
  setNotifyEmail(userId: ID, on: boolean): void {
    this.db.prepare("UPDATE users SET notify_email = ? WHERE id = ?").run(on ? 1 : 0, userId);
    this.store.outbox.person(userId, { type: "notify.email", on });
  }

  /**
   * The members of a conversation who asked to be mailed about what they
   * missed, with the address they confirmed. An address waiting on its link
   * is not one.
   */
  mailedMembers(channelId: ID): { userId: ID; email: string }[] {
    return mailedMemberRow
      .all(
        this.db.prepare(
          `SELECT u.id AS user_id, u.email
           FROM channel_members cm JOIN users u ON u.id = cm.user_id
           WHERE cm.channel_id = ? AND u.notify_email = 1 AND u.deactivated = 0
             AND u.email IS NOT NULL AND u.email_verified_at IS NOT NULL`,
        ),
        channelId,
      )
      .map((r) => ({ userId: r.user_id, email: r.email }));
  }

  /** Whether this account finished or put away Getting started (K26). */
  gettingStartedDone(userId: ID): boolean {
    return (
      gettingStartedRow.get(
        this.db.prepare("SELECT getting_started_done FROM users WHERE id = ?"),
        userId,
      )?.getting_started_done === 1
    );
  }

  /** Every device of this account hears of it, so the list goes from each. */
  setGettingStartedDone(userId: ID, done: boolean): void {
    this.db
      .prepare("UPDATE users SET getting_started_done = ? WHERE id = ?")
      .run(done ? 1 : 0, userId);
    this.store.outbox.person(userId, { type: "gettingStarted", done });
  }

  /** Holds the workspace's welcome for this account until it first signs in (K26). */
  holdWelcome(userId: ID): void {
    this.db.prepare("UPDATE users SET welcome_pending = 1 WHERE id = ?").run(userId);
  }

  /** Whether a welcome waited for this account; it waits no longer either way. */
  takeWelcome(userId: ID): boolean {
    return (
      this.db
        .prepare("UPDATE users SET welcome_pending = 0 WHERE id = ? AND welcome_pending = 1")
        .run(userId).changes === 1
    );
  }

  /** The people this account blocked, oldest first. */
  blockedIds(userId: ID): ID[] {
    const rows = blockedRow.all(
      this.db.prepare(
        "SELECT blocked_id FROM user_blocks WHERE user_id = ? ORDER BY created_at, blocked_id",
      ),
      userId,
    );
    return rows.map((row) => row.blocked_id);
  }

  /**
   * Blocks or unblocks someone for this account; whether anything changed.
   * Only this account's devices hear of it: whoever is blocked is told nothing.
   */
  setBlocked(userId: ID, otherId: ID, blocked: boolean): boolean {
    const changed =
      (blocked
        ? this.db
            .prepare(
              "INSERT OR IGNORE INTO user_blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)",
            )
            .run(userId, otherId, Date.now())
        : this.db
            .prepare("DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?")
            .run(userId, otherId)
      ).changes === 1;
    if (!changed) return false;
    this.store.outbox.person(userId, () => ({ type: "blocks", blocked: this.blockedIds(userId) }), {
      key: "blocks",
    });
    // A request they sent meanwhile shows now.
    if (!blocked) this.tellFriends(userId);
    this.store.outbox.mentions([userId]);
    return true;
  }

  /** This account's keywords (K11), in its order, with when each was added. */
  keywordsAdded(userId: ID): { keyword: string; addedAt: number }[] {
    return keywordRow
      .all(
        this.db.prepare(
          "SELECT keyword, added_at FROM user_keywords WHERE user_id = ? ORDER BY position",
        ),
        userId,
      )
      .map((row) => ({ keyword: row.keyword, addedAt: row.added_at }));
  }

  keywords(userId: ID): string[] {
    return this.keywordsAdded(userId).map((k) => k.keyword);
  }

  /** Each of these accounts' keywords in its order, in one read; one with none is left out. */
  keywordsOfEach(userIds: readonly ID[]): Map<ID, string[]> {
    const rows = userKeywordRow.all(
      this.db.prepare(
        `SELECT user_id, keyword FROM user_keywords
         WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY user_id, position`,
      ),
      JSON.stringify(userIds),
    );
    const each = new Map<ID, string[]>();
    for (const { user_id, keyword } of rows) {
      const list = each.get(user_id);
      if (list) list.push(keyword);
      else each.set(user_id, [keyword]);
    }
    return each;
  }

  /**
   * Replaces this account's keywords and tells its devices. One it had
   * already, however it is written now, keeps when it was first added, so
   * Activity goes on finding it as far back as before. In a transaction.
   */
  setKeywords(userId: ID, keywords: readonly string[]): void {
    const added = new Map(
      this.keywordsAdded(userId).map((k) => [keywordKey(k.keyword), k.addedAt]),
    );
    const now = Date.now();
    this.db.prepare("DELETE FROM user_keywords WHERE user_id = ?").run(userId);
    const insert = this.db.prepare(
      "INSERT INTO user_keywords (user_id, keyword, position, added_at) VALUES (?, ?, ?, ?)",
    );
    keywords.forEach((keyword, position) =>
      insert.run(userId, keyword, position, added.get(keywordKey(keyword)) ?? now),
    );
    this.store.outbox.person(
      userId,
      () => ({ type: "keywords", keywords: this.keywords(userId) }),
      { key: "keywords" },
    );
  }

  removeFriend(userId: ID, otherId: ID): void {
    const [low, high] = [userId, otherId].sort();
    this.db
      .prepare(`DELETE FROM friendships WHERE user_low = ? AND user_high = ?`)
      .run(low!, high!);
    this.tellFriends(userId, otherId);
  }

  count(): number {
    return countOf(
      this.db.prepare("SELECT COUNT(*) AS n FROM users WHERE is_bot = 0 AND remote_peer IS NULL"),
    );
  }

  create(input: {
    handle: string;
    displayName: string;
    passwordHash: string;
    salt: string;
    role: Role;
    /** When the account was made somewhere else, for people brought in from another app. */
    createdAt?: number;
  }): User {
    const now = input.createdAt ?? Date.now();
    const id = ulid(now);
    this.db
      .prepare(
        `INSERT INTO users (id, handle, display_name, password_hash, salt, role, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.handle, input.displayName, input.passwordHash, input.salt, input.role, now);
    return this.get(id)!;
  }

  get(id: ID): User | null {
    const r = userRow.get(this.db.prepare("SELECT * FROM users WHERE id = ?"), id);
    return r ? toUser(r) : null;
  }

  /**
   * Whether a handle is spoken for: by a person, by a user group, or as one
   * of the words that mean the whole room. People and groups share one name
   * space (J13), so `@design` names one or the other, never both. Every place
   * that gives out a handle asks this.
   */
  handleTaken(handle: string): boolean {
    if (RESERVED_HANDLES.includes(handle)) return true;
    return (
      this.db
        .prepare(
          "SELECT 1 FROM users WHERE handle = ? UNION ALL SELECT 1 FROM user_groups WHERE handle = ?",
        )
        .get(handle, handle) !== undefined
    );
  }

  authByHandle(handle: string): (User & { passwordHash: string; salt: string }) | null {
    const r = userRow.get(this.db.prepare("SELECT * FROM users WHERE handle = ?"), handle);
    if (!r) return null;
    return { ...toUser(r), passwordHash: r.password_hash, salt: r.salt };
  }

  /**
   * Everyone, by handle. Every connect asks for this, so it is kept until
   * `users` changes: reading and shaping every row again cost about 11 ms a
   * connect with 2,000 people. What is kept is frozen, so no caller can change
   * what the next one reads; each gets its own array. Inside a transaction it
   * is read afresh and not kept, since that transaction may yet be undone.
   */
  list(): User[] {
    if (this.db.isTransaction) return this.readList();
    return this.kept().users.slice();
  }

  /**
   * `list()` as the JSON a connect sends, kept with it: every connect wrote
   * the same 420 kB again for 2,000 people, about 1.3 ms each, and a restart
   * has everyone connect at once.
   */
  listJson(): string {
    if (this.db.isTransaction) return JSON.stringify(this.readList());
    const kept = this.kept();
    return (kept.json ??= JSON.stringify(kept.users));
  }

  private kept(): { users: readonly User[]; json?: string } {
    const version = usersVersion(this.db);
    if (this.everyone?.version !== version)
      this.everyone = {
        version,
        users: this.readList().map((user) => Object.freeze(user)),
      };
    return this.everyone;
  }

  private everyone: { version: string; users: readonly User[]; json?: string } | null = null;

  private readList(): User[] {
    return userRow.all(this.db.prepare("SELECT * FROM users ORDER BY handle")).map(toUser);
  }

  /** The accounts whose status was to clear itself by `now`. */
  expiredStatusUserIds(now: number): ID[] {
    return idRow
      .all(
        this.db.prepare(
          "SELECT id FROM users WHERE status_expires_at IS NOT NULL AND status_expires_at <= ?",
        ),
        now,
      )
      .map((row) => row.id);
  }

  /** When the next status clears itself, or null when none will. */
  nextStatusExpiry(): number | null {
    return nextExpiryRow.get(
      this.db.prepare(
        "SELECT MIN(status_expires_at) AS next FROM users WHERE status_expires_at IS NOT NULL",
      ),
    )!.next;
  }

  /**
   * Someone's time out while it lasts (K24), or null. It ends by itself:
   * one whose time has passed is not asked about, and stays until the next.
   */
  timeout(id: ID, now = Date.now()): Timeout | null {
    const r = timeoutRow.get(
      this.db.prepare(
        "SELECT id, timed_out_until, timed_out_reason FROM users WHERE id = ? AND timed_out_until > ?",
      ),
      id,
      now,
    );
    return r ? timeoutOf(r) : null;
  }

  /** Every time out still running, by person, for the admins' list of people. */
  timeouts(now = Date.now()): Map<ID, Timeout> {
    const rows = timeoutRow.all(
      this.db.prepare(
        "SELECT id, timed_out_until, timed_out_reason FROM users WHERE timed_out_until > ?",
      ),
      now,
    );
    return new Map(rows.map((r) => [r.id, timeoutOf(r)]));
  }

  /** Times someone out until `timeout.until`, or ends it with null (K24). */
  setTimeout(id: ID, timeout: Timeout | null): void {
    this.db
      .prepare("UPDATE users SET timed_out_until = ?, timed_out_reason = ? WHERE id = ?")
      .run(timeout?.until ?? null, timeout?.reason ?? null, id);
  }

  /** The explicit member grant, independent of permission conferred by an admin role. */
  invitePermission(id: ID): boolean {
    return (
      canInviteRow.get(this.db.prepare("SELECT can_invite FROM users WHERE id = ?"), id)
        ?.can_invite === 1
    );
  }

  update(
    id: ID,
    patch: {
      displayName?: string;
      statusText?: string;
      statusEmoji?: string;
      statusExpiresAt?: number | null;
      dndUntil?: number | null;
      role?: Role;
      deactivated?: boolean;
      canInvite?: boolean;
      timeZone?: string | null;
      away?: boolean;
      /** K27: "" or null removes one. */
      pronouns?: string | null;
      title?: string | null;
      about?: string | null;
      phone?: string | null;
    },
  ): User {
    const sets: string[] = [];
    const params: SQLInputValue[] = [];
    if (patch.displayName !== undefined) {
      sets.push("display_name = ?");
      params.push(patch.displayName);
    }
    if (patch.statusText !== undefined) {
      sets.push("status_text = ?");
      params.push(patch.statusText);
    }
    if (patch.statusEmoji !== undefined) {
      sets.push("status_emoji = ?");
      params.push(patch.statusEmoji);
    }
    if (patch.statusExpiresAt !== undefined) {
      sets.push("status_expires_at = ?");
      params.push(patch.statusExpiresAt);
    }
    if (patch.dndUntil !== undefined) {
      sets.push("dnd_until = ?");
      params.push(patch.dndUntil);
    }
    if (patch.role !== undefined) {
      sets.push("role = ?");
      params.push(patch.role);
    }
    if (patch.deactivated !== undefined) {
      sets.push("deactivated = ?");
      params.push(patch.deactivated ? 1 : 0);
    }
    if (patch.canInvite !== undefined) {
      sets.push("can_invite = ?");
      params.push(patch.canInvite ? 1 : 0);
    }
    if (patch.timeZone !== undefined) {
      sets.push("time_zone = ?");
      params.push(patch.timeZone);
    }
    if (patch.away !== undefined) {
      sets.push("away = ?");
      params.push(patch.away ? 1 : 0);
    }
    for (const field of ["pronouns", "title", "about", "phone"] as const) {
      if (patch[field] === undefined) continue;
      sets.push(`${field} = ?`);
      params.push(patch[field] || null);
    }
    if (sets.length > 0) {
      this.db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...params, id);
    }
    // What this account scheduled while deactivated can go at the next flush.
    if (patch.deactivated === false) this.store.scheduled.wakeHeld({ userId: id });
    if (patch.deactivated === true)
      this.store.scheduled.stopRepeatsOf({ userId: id }, REPEAT_STOPPED.deactivated);
    return this.get(id)!;
  }

  /** Someone's phone number (K27), "" when they gave none. Never for a guest to read. */
  phone(userId: ID): string {
    return (
      phoneRow.get(this.db.prepare("SELECT phone FROM users WHERE id = ?"), userId)?.phone ?? ""
    );
  }

  /** Whether this account set itself away by hand (E9). */
  isAway(userId: ID): boolean {
    return awayRow.get(this.db.prepare("SELECT away FROM users WHERE id = ?"), userId)?.away === 1;
  }

  /** Everyone who did. */
  awayIds(): Set<ID> {
    const rows = idRow.all(this.db.prepare("SELECT id FROM users WHERE away = 1"));
    return new Set(rows.map((row) => row.id));
  }

  avatar(userId: ID): { type: string; bytes: Buffer; version: string } | null {
    const row = avatarRow.get(
      this.db.prepare(
        `SELECT a.type, a.bytes, u.avatar_version FROM user_avatars a
         JOIN users u ON u.id = a.user_id WHERE a.user_id = ?`,
      ),
      userId,
    );
    if (!row?.avatar_version) return null;
    return { type: row.type, bytes: Buffer.from(row.bytes), version: row.avatar_version };
  }

  /** Keeps a new profile picture for an account, or with null removes it; gives the user. */
  setAvatar(userId: ID, picture: { type: string; bytes: Buffer; version: string } | null): User {
    if (picture) {
      this.db
        .prepare(
          `INSERT INTO user_avatars (user_id, type, bytes) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET type = excluded.type, bytes = excluded.bytes`,
        )
        .run(userId, picture.type, picture.bytes);
    } else this.db.prepare("DELETE FROM user_avatars WHERE user_id = ?").run(userId);
    this.db
      .prepare("UPDATE users SET avatar_version = ? WHERE id = ?")
      .run(picture?.version ?? null, userId);
    return this.get(userId)!;
  }

  /** When each account was last seen, for the admin list. */
  lastSeenByUser(): Record<ID, number> {
    const rows = lastSeenRow.all(
      this.db.prepare("SELECT user_id, MAX(last_seen_at) AS seen FROM sessions GROUP BY user_id"),
    );
    return Object.fromEntries(rows.map((r) => [r.user_id, r.seen]));
  }

  isGuest(userId: ID): boolean {
    return (
      roleRow.get(this.db.prepare("SELECT role FROM users WHERE id = ?"), userId)?.role === "guest"
    );
  }
}
