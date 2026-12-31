import type { EventEnvelope, ID, WorkspaceEvent } from "@ownbase/protocol";
import type { DatabaseSync } from "node:sqlite";
import { AccountStore } from "./accounts/store.js";
import { AuditLog } from "./admin/auditLog.js";
import { ReportStore } from "./admin/reportStore.js";
import { DeliveryStore } from "./apps/deliveryStore.js";
import { AppStore } from "./apps/store.js";
import { ChannelStore } from "./channels/store.js";
import { Settings } from "./core/settings.js";
import { EmailStore } from "./email/store.js";
import { EmojiStore } from "./emoji/store.js";
import { GroupStore } from "./groups/store.js";
import { Outbox } from "./events/outbox.js";
import { FileStore } from "./files/store.js";
import { MessageStore } from "./messages/store.js";
import { PeopleStore } from "./people/store.js";
import { PollStore } from "./polls/store.js";
import { PushStore } from "./push/store.js";
import { ReminderStore } from "./reminders/store.js";
import { SavedStore } from "./saved/store.js";
import { ScheduledStore } from "./scheduled/store.js";
import { SearchStore } from "./search/store.js";
import { SharingStore } from "./sharing/store.js";
import { ThreadStore } from "./threads/store.js";

/** How many of the newest events are kept for clients catching up; see `pruneEvents`. */
const EVENTS_KEPT = 20_000;

/** How many old events one step of pruning removes: about 50 ms of work at most. */
export const EVENT_PRUNE_STEP = 2_000;

export class Store {
  /** What the writes here have to tell people, sent once they are committed. */
  readonly outbox: Outbox = new Outbox({
    memberIds: (channelId) => this.channels.memberIds(channelId),
    unreadMentionCounts: (userId) => this.channels.unreadMentionCounts(userId),
  });
  /** The workspace's settings, kept in `meta`; see core/settings.ts. */
  readonly settings: Settings;
  readonly accounts: AccountStore;
  readonly people: PeopleStore;
  readonly channels: ChannelStore;
  readonly messages: MessageStore;
  readonly files: FileStore;
  readonly search: SearchStore;
  readonly threads: ThreadStore;
  readonly scheduled: ScheduledStore;
  readonly saved: SavedStore;
  readonly polls: PollStore;
  readonly reminders: ReminderStore;
  readonly apps: AppStore;
  readonly deliveries: DeliveryStore;
  readonly audit: AuditLog;
  readonly reports: ReportStore;
  readonly push: PushStore;
  readonly email: EmailStore;
  readonly emoji: EmojiStore;
  readonly groups: GroupStore;
  readonly sharing: SharingStore;

  constructor(readonly db: DatabaseSync) {
    this.settings = new Settings(this);
    this.accounts = new AccountStore(db, this);
    this.people = new PeopleStore(db, this);
    this.channels = new ChannelStore(db, this);
    this.messages = new MessageStore(db, this);
    this.files = new FileStore(db, this);
    this.search = new SearchStore(db, this);
    this.threads = new ThreadStore(db, this);
    this.scheduled = new ScheduledStore(db, this);
    this.saved = new SavedStore(db, this);
    this.polls = new PollStore(db, this);
    this.reminders = new ReminderStore(db, this);
    this.apps = new AppStore(db, this);
    this.deliveries = new DeliveryStore(db);
    this.audit = new AuditLog(db);
    this.reports = new ReportStore(db, this);
    this.push = new PushStore(db);
    this.email = new EmailStore(db);
    this.emoji = new EmojiStore(db);
    this.groups = new GroupStore(db);
    this.sharing = new SharingStore(db, this);
  }

  /** Only synchronous database work belongs here; publish events after this returns. */
  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    const mark = this.outbox.begin();
    let value: T;
    try {
      value = work();
      this.db.exec("COMMIT");
    } catch (error) {
      this.outbox.rollback(mark);
      // SQLite has already rolled back after some failures, a full disk among
      // them; a ROLLBACK then would throw and hide the error that stopped it.
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
    this.outbox.commit();
    return value;
  }

  // ---------- meta ----------

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }

  listMeta(prefix: string): { key: string; value: string }[] {
    return this.db
      .prepare("SELECT key, value FROM meta WHERE substr(key, 1, ?) = ? ORDER BY key")
      .all(prefix.length, prefix) as { key: string; value: string }[];
  }

  /**
   * True if the user may read the channel (public, or member of non-public).
   * A guest reads public channels only, whatever membership it might be given.
   */
  canAccess(channelId: ID, userId: ID): boolean {
    const r = this.db.prepare("SELECT type FROM channels WHERE id = ?").get(channelId) as
      | { type: string }
      | undefined;
    if (!r) return false;
    if (r.type === "public") return true;
    return this.channels.isMember(channelId, userId) && !this.people.isGuest(userId);
  }

  // ---------- event log ----------

  /**
   * `messageId` is the message it is about, kept beside the payload so that
   * removing the message finds every copy of its words without reading the
   * whole log (messages/eventLog.ts).
   */
  appendEvent(event: WorkspaceEvent, channelId: ID | null, messageId: ID | null): EventEnvelope {
    const res = this.db
      .prepare(
        "INSERT INTO events (channel_id, type, payload, created_at, message_id) VALUES (?, ?, ?, ?, ?)",
      )
      .run(channelId, event.type, JSON.stringify(event), Date.now(), messageId);
    return { seq: Number(res.lastInsertRowid), event };
  }

  currentSeq(): number {
    const r = this.db.prepare("SELECT COALESCE(MAX(seq), 0) s FROM events").get() as { s: number };
    return r.s;
  }

  minSeq(): number {
    const r = this.db.prepare("SELECT COALESCE(MIN(seq), 0) s FROM events").get() as { s: number };
    return r.s;
  }

  /** Events after `afterSeq` visible to the user. Null = too far behind, client must resync. */
  eventsSince(afterSeq: number, userId: ID, limit = 2000): EventEnvelope[] | null {
    const rows = this.storedEventsSince(afterSeq, userId, limit);
    return (
      rows?.map((r) => ({ seq: r.seq, event: JSON.parse(r.payload) as WorkspaceEvent })) ?? null
    );
  }

  /**
   * `eventsSince` as stored: each event's JSON as it was written, for a
   * replay to send as it is rather than parse and write out again.
   */
  storedEventsSince(
    afterSeq: number,
    userId: ID,
    limit = 2000,
  ): { seq: number; payload: string }[] | null {
    const min = this.minSeq();
    if (min > 0 && afterSeq < min - 1) return null;
    const rows = this.db
      .prepare(
        `SELECT e.seq, e.payload FROM events e
         LEFT JOIN channels c ON c.id = e.channel_id
         WHERE e.seq > ? AND (
           e.channel_id IS NULL
           OR c.type = 'public'
           OR EXISTS (SELECT 1 FROM channel_members m WHERE m.channel_id = e.channel_id AND m.user_id = ?)
         )
         ORDER BY e.seq LIMIT ?`,
      )
      .all(afterSeq, userId, limit + 1) as { seq: number; payload: string }[];
    return rows.length > limit ? null : rows;
  }

  pruneEvents(keep = EVENTS_KEPT): void {
    const cutoff = this.eventsCutoff(keep);
    while (this.pruneEventsStep(cutoff) === EVENT_PRUNE_STEP);
  }

  /** The last event that keeping the newest `keep` removes. */
  eventsCutoff(keep = EVENTS_KEPT): number {
    return this.currentSeq() - keep;
  }

  /**
   * Removes up to `EVENT_PRUNE_STEP` of the oldest events at or before
   * `cutoff`, and says how many. With 200 people an hour adds some 200,000
   * events, and one statement for all of them held the server for 2 s (J06),
   * so the hourly round takes them a step at a time.
   */
  pruneEventsStep(cutoff: number): number {
    return Number(
      this.db
        .prepare(
          "DELETE FROM events WHERE seq IN (SELECT seq FROM events WHERE seq <= ? ORDER BY seq LIMIT ?)",
        )
        .run(cutoff, EVENT_PRUNE_STEP).changes,
    );
  }

  /** The database's size on disk, without its write-ahead log. */
  databaseBytes(): number {
    const pages = this.db.prepare("PRAGMA page_count").get() as { page_count: number };
    const size = this.db.prepare("PRAGMA page_size").get() as { page_size: number };
    return pages.page_count * size.page_size;
  }

  /** App events waiting and given up on, for admin status: counts only (OPS-10). */
  deliveryCounts(): { waiting: number; oldestWaitingAt: number | null; failed: number } {
    const deliveries = this.db
      .prepare(
        `SELECT COUNT(*) FILTER (WHERE failed_at IS NULL) AS waiting,
                MIN(created_at) FILTER (WHERE failed_at IS NULL) AS oldest,
                COUNT(*) FILTER (WHERE failed_at IS NOT NULL) AS failed
         FROM event_deliveries`,
      )
      .get() as { waiting: number; oldest: number | null; failed: number };
    return {
      waiting: deliveries.waiting,
      oldestWaitingAt: deliveries.oldest,
      failed: deliveries.failed,
    };
  }
}
