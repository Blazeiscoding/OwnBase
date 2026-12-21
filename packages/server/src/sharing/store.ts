import type { ID, SharedChannelLink, User } from "@ownbase/protocol";
import type { DatabaseSync } from "node:sqlite";
import { countOf, oneOf, shape, type RowOf } from "../core/rows.js";
import { ulid } from "../ids.js";
import type { Store } from "../store.js";
import type { PersonWire } from "./wire.js";

/**
 * A link's state as stored. `claiming` is an `invited` link whose code
 * another server is using right now: no second use can start while it is
 * checked, and a check that fails puts it back.
 */
export type StoredLinkState = "invited" | "claiming" | "joining" | "active" | "ended";

const linkRow = shape({
  id: "text",
  channel_id: "text?",
  state: oneOf({
    invited: true,
    claiming: true,
    joining: true,
    active: true,
    ended: true,
  } satisfies Record<StoredLinkState, true>),
  peer_url: "text?",
  peer_name: "text",
  peer_workspace_id: "text?",
  peer_link_id: "text?",
  secret: "text?",
  code_hash: "text?",
  code_expires_at: "number?",
  sent_upto: "number",
  received_upto: "number",
  attempts: "number",
  next_attempt_at: "number?",
  last_error: "text?",
  last_error_at: "number?",
  last_delivered_at: "number?",
  created_by: "text",
  created_at: "number",
  ended_at: "number?",
});
export type LinkRow = RowOf<typeof linkRow.columns>;

const outboxRow = shape({ n: "number", body: "text" });
const deliveryRow = shape({
  failing: "number",
  attempts: "number",
  waiting: "number",
  oldest: "number?",
});
const localIdRow = shape({ local_id: "text" });
const remoteIdRow = shape({ remote_id: "text" });
const nextRow = shape({ next: "number" });

/** The kinds of thing whose ids are mapped between two workspaces. */
export type MappedKind = "user" | "message" | "file";

/** Shared channels (K32): each side of a link, the changes waiting to go, and the ids each side gave. */
export class SharingStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly store: Store,
  ) {}

  // ---------- links ----------

  get(id: ID): LinkRow | null {
    return linkRow.get(this.db.prepare("SELECT * FROM shared_links WHERE id = ?"), id) ?? null;
  }

  /** The link a channel is shared by now, or is offered by: any that has not ended. */
  liveForChannel(channelId: ID): LinkRow | null {
    return (
      linkRow.get(
        this.db.prepare(
          "SELECT * FROM shared_links WHERE channel_id = ? AND state != 'ended' ORDER BY created_at DESC LIMIT 1",
        ),
        channelId,
      ) ?? null
    );
  }

  /** The active link a channel is shared by, if it is. */
  activeForChannel(channelId: ID): LinkRow | null {
    const link = this.liveForChannel(channelId);
    return link?.state === "active" ? link : null;
  }

  list(): LinkRow[] {
    return linkRow.all(this.db.prepare("SELECT * FROM shared_links ORDER BY created_at DESC"));
  }

  /** Every link that sends and receives now. */
  active(): LinkRow[] {
    return linkRow.all(
      this.db.prepare("SELECT * FROM shared_links WHERE state = 'active' ORDER BY created_at"),
    );
  }

  /** A link as an owner or admin sees it. */
  view(row: LinkRow): SharedChannelLink {
    return {
      id: row.id,
      channelId: row.channel_id,
      state: row.state === "claiming" ? "invited" : row.state,
      peerName: row.peer_name,
      peerUrl: row.peer_url,
      codeExpiresAt:
        row.state === "invited" || row.state === "claiming" ? row.code_expires_at : null,
      createdAt: row.created_at,
      createdBy: row.created_by,
      endedAt: row.ended_at,
      waiting: row.state === "active" ? this.waiting(row.id) : 0,
      lastError: row.last_error,
      lastErrorAt: row.last_error_at,
      lastDeliveredAt: row.last_delivered_at,
    };
  }

  /** A link offered by a share code; one nobody used yet is given the new code instead. */
  offer(channelId: ID, createdBy: ID, codeHash: string, expiresAt: number): LinkRow {
    const waiting = this.liveForChannel(channelId);
    if (waiting && waiting.state === "invited") {
      this.db
        .prepare(
          "UPDATE shared_links SET code_hash = ?, code_expires_at = ?, created_by = ?, created_at = ? WHERE id = ?",
        )
        .run(codeHash, expiresAt, createdBy, Date.now(), waiting.id);
      return this.get(waiting.id)!;
    }
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO shared_links (id, channel_id, state, code_hash, code_expires_at, created_by, created_at)
         VALUES (?, ?, 'invited', ?, ?, ?, ?)`,
      )
      .run(id, channelId, codeHash, expiresAt, createdBy, Date.now());
    return this.get(id)!;
  }

  /**
   * Takes an offered link for the server using its code, if the code is
   * right and still good. Null otherwise; nothing changes.
   */
  claim(id: ID, codeHash: string, now = Date.now()): LinkRow | null {
    const changed = this.db
      .prepare(
        `UPDATE shared_links SET state = 'claiming'
         WHERE id = ? AND state = 'invited' AND code_hash = ? AND code_expires_at > ?`,
      )
      .run(id, codeHash, now).changes;
    return changed === 1 ? this.get(id) : null;
  }

  /** Puts back a link whose claim failed, so its code can be used again. */
  unclaim(id: ID): void {
    this.db
      .prepare("UPDATE shared_links SET state = 'invited' WHERE id = ? AND state = 'claiming'")
      .run(id);
  }

  /** This side of a link being joined by a code from another server. */
  startJoining(input: { peerUrl: string; secret: string; createdBy: ID }): LinkRow {
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO shared_links (id, state, peer_url, secret, created_by, created_at)
         VALUES (?, 'joining', ?, ?, ?, ?)`,
      )
      .run(id, input.peerUrl, input.secret, input.createdBy, Date.now());
    return this.get(id)!;
  }

  /** Forgets a join that did not happen. */
  dropJoining(id: ID): void {
    this.db.prepare("DELETE FROM shared_links WHERE id = ? AND state = 'joining'").run(id);
  }

  /** Both servers agreed: the link sends and receives from now on. */
  activate(
    id: ID,
    input: {
      channelId: ID;
      peerUrl: string;
      peerName: string;
      peerWorkspaceId: string;
      peerLinkId: ID;
      secret: string;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE shared_links SET state = 'active', channel_id = ?, peer_url = ?, peer_name = ?,
           peer_workspace_id = ?, peer_link_id = ?, secret = ?, code_hash = NULL, code_expires_at = NULL,
           last_delivered_at = ?
         WHERE id = ?`,
      )
      .run(
        input.channelId,
        input.peerUrl,
        input.peerName,
        input.peerWorkspaceId,
        input.peerLinkId,
        input.secret,
        Date.now(),
        id,
      );
  }

  /** Stops a link for good, dropping what was waiting to go. True when it was not already ended. */
  end(id: ID, now = Date.now()): boolean {
    const changed = this.db
      .prepare(
        `UPDATE shared_links SET state = 'ended', ended_at = ?, code_hash = NULL, code_expires_at = NULL,
           next_attempt_at = NULL
         WHERE id = ? AND state != 'ended'`,
      )
      .run(now, id).changes;
    this.db.prepare("DELETE FROM shared_outbox WHERE link_id = ?").run(id);
    return changed === 1;
  }

  /** The other workspace's new name, on the link. */
  setPeerName(id: ID, name: string): void {
    this.db.prepare("UPDATE shared_links SET peer_name = ? WHERE id = ?").run(name, id);
  }

  /** Marks a channel as shared with a workspace by that name, or as no longer shared. */
  markChannel(channelId: ID, workspace: string, ended: boolean): void {
    this.db
      .prepare("UPDATE channels SET shared_with = ?, shared_ended = ? WHERE id = ?")
      .run(workspace, ended ? 1 : 0, channelId);
  }

  // ---------- the outbox ----------

  /** Queues a change for the other server; it goes after everything queued before it. */
  enqueue(linkId: ID, body: string): number {
    const { next } = nextRow.get(
      this.db.prepare(
        `SELECT MAX(COALESCE((SELECT MAX(n) FROM shared_outbox WHERE link_id = ?), 0),
                    (SELECT sent_upto FROM shared_links WHERE id = ?)) + 1 AS next`,
      ),
      linkId,
      linkId,
    )!;
    this.db
      .prepare("INSERT INTO shared_outbox (link_id, n, body, created_at) VALUES (?, ?, ?, ?)")
      .run(linkId, next, body, Date.now());
    return next;
  }

  /** The next changes to send, in order, from after what the other server confirmed. */
  pending(linkId: ID, limit: number): { n: number; body: string }[] {
    return outboxRow.all(
      this.db.prepare(
        `SELECT o.n, o.body FROM shared_outbox o JOIN shared_links l ON l.id = o.link_id
         WHERE o.link_id = ? AND o.n > l.sent_upto ORDER BY o.n LIMIT ?`,
      ),
      linkId,
      limit,
    );
  }

  waiting(linkId: ID): number {
    return countOf(
      this.db.prepare("SELECT COUNT(*) AS n FROM shared_outbox WHERE link_id = ?"),
      linkId,
    );
  }

  /**
   * How sending goes over every active link: those failing, the changes
   * waiting, and, while any link fails, since when its oldest change has
   * waited and the most tries in a row.
   */
  deliveries() {
    const links = deliveryRow.all(
      this.db.prepare(
        `SELECT l.last_error IS NOT NULL AS failing, l.attempts, COUNT(o.n) AS waiting,
           MIN(o.created_at) AS oldest
         FROM shared_links l LEFT JOIN shared_outbox o ON o.link_id = l.id
         WHERE l.state = 'active' GROUP BY l.id`,
      ),
    );
    const oldest = (of: typeof links) => {
      const times = of.flatMap((link) => (link.oldest === null ? [] : [link.oldest]));
      return times.length > 0 ? Math.min(...times) : null;
    };
    const failing = links.filter((link) => link.failing);
    return {
      counts: {
        active: links.length,
        failing: failing.length,
        waiting: links.reduce((sum, link) => sum + link.waiting, 0),
        oldestWaitingAt: oldest(links),
      },
      failure:
        failing.length === 0
          ? null
          : {
              since: oldest(failing) ?? Date.now(),
              failures: Math.max(...failing.map((link) => link.attempts)),
            },
    };
  }

  /** The other server has everything up to `upto`: forget it, and clear any failure. */
  confirmed(linkId: ID, upto: number, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE shared_links SET sent_upto = MAX(sent_upto, ?), attempts = 0, next_attempt_at = NULL,
           last_error = NULL, last_error_at = NULL, last_delivered_at = ?
         WHERE id = ?`,
      )
      .run(upto, now, linkId);
    this.db.prepare("DELETE FROM shared_outbox WHERE link_id = ? AND n <= ?").run(linkId, upto);
  }

  /** The other server asks to have everything after `upto` again. */
  rewind(linkId: ID, upto: number): void {
    this.db.prepare("UPDATE shared_links SET sent_upto = ? WHERE id = ?").run(upto, linkId);
  }

  /** A try that failed: why, and when to try again. */
  failed(linkId: ID, error: string, retryAt: number, now = Date.now()): void {
    this.db
      .prepare(
        `UPDATE shared_links SET attempts = attempts + 1, next_attempt_at = ?, last_error = ?, last_error_at = ?
         WHERE id = ?`,
      )
      .run(retryAt, error.slice(0, 300), now, linkId);
  }

  /** Changes from the other server applied, up to `upto`. */
  received(linkId: ID, upto: number): void {
    this.db.prepare("UPDATE shared_links SET received_upto = ? WHERE id = ?").run(upto, linkId);
  }

  // ---------- ids ----------

  /** This server's id for something the other workspace knows as `remoteId`. */
  localId(peer: string, kind: MappedKind, remoteId: string): ID | null {
    return (
      localIdRow.get(
        this.db.prepare(
          "SELECT local_id FROM shared_ids WHERE peer = ? AND kind = ? AND remote_id = ?",
        ),
        peer,
        kind,
        remoteId,
      )?.local_id ?? null
    );
  }

  /** The other workspace's id for something of its that this server knows as `localId`. */
  remoteId(peer: string, kind: MappedKind, localId: ID): string | null {
    return (
      remoteIdRow.get(
        this.db.prepare(
          "SELECT remote_id FROM shared_ids WHERE peer = ? AND kind = ? AND local_id = ?",
        ),
        peer,
        kind,
        localId,
      )?.remote_id ?? null
    );
  }

  map(peer: string, kind: MappedKind, remoteId: string, localId: ID): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO shared_ids (peer, kind, remote_id, local_id) VALUES (?, ?, ?, ?)",
      )
      .run(peer, kind, remoteId, localId);
  }

  // ---------- people from the other workspace ----------

  /**
   * Makes or updates this server's copy of someone from another workspace.
   * They have no password and no sessions, so they never sign in here. Says
   * whether the row is new, for telling everyone they joined.
   */
  upsertPerson(
    peer: string,
    workspace: string,
    person: PersonWire,
  ): { user: User; created: boolean } {
    const existing = this.localId(peer, "user", person.id);
    const fields = {
      display_name: person.displayName.trim() || person.handle,
      status_text: person.statusText,
      status_emoji: person.statusEmoji,
      title: person.title || null,
      pronouns: person.pronouns || null,
      about: person.about || null,
      time_zone: person.timeZone || null,
      deactivated: person.deactivated ? 1 : 0,
    };
    if (existing) {
      this.db
        .prepare(
          `UPDATE users SET display_name = ?, status_text = ?, status_emoji = ?, title = ?, pronouns = ?,
             about = ?, time_zone = ?, deactivated = ?, remote_workspace = ?
           WHERE id = ? AND remote_peer = ?`,
        )
        .run(
          fields.display_name,
          fields.status_text,
          fields.status_emoji,
          fields.title,
          fields.pronouns,
          fields.about,
          fields.time_zone,
          fields.deactivated,
          workspace,
          existing,
          peer,
        );
      return { user: this.store.people.get(existing)!, created: false };
    }
    const id = ulid();
    this.db
      .prepare(
        `INSERT INTO users (id, handle, display_name, password_hash, salt, role, is_bot, deactivated,
           status_text, status_emoji, title, pronouns, about, time_zone, created_at, remote_peer,
           remote_workspace, getting_started_done)
         VALUES (?, ?, ?, '', '', 'member', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        id,
        this.remoteHandle(person.handle, workspace),
        fields.display_name,
        person.isBot ? 1 : 0,
        fields.deactivated,
        fields.status_text,
        fields.status_emoji,
        fields.title,
        fields.pronouns,
        fields.about,
        fields.time_zone,
        Date.now(),
        peer,
        workspace,
      );
    this.map(peer, "user", person.id, id);
    return { user: this.store.people.get(id)!, created: true };
  }

  /** Renames the other workspace on every copy of its people. */
  renamePeer(peer: string, workspace: string): ID[] {
    const ids = localIdRow
      .all(
        this.db.prepare(
          "SELECT id AS local_id FROM users WHERE remote_peer = ? AND COALESCE(remote_workspace, '') != ?",
        ),
        peer,
        workspace,
      )
      .map((r) => r.local_id);
    this.db
      .prepare("UPDATE users SET remote_workspace = ? WHERE remote_peer = ?")
      .run(workspace, peer);
    return ids;
  }

  /** Whether `userId` is someone from another workspace. */
  isRemote(userId: ID): boolean {
    return (
      this.db
        .prepare("SELECT 1 FROM users WHERE id = ? AND remote_peer IS NOT NULL")
        .get(userId) !== undefined
    );
  }

  /** The workspace a remote person comes from, by its id. */
  peerOf(userId: ID): string | null {
    const row = this.db.prepare("SELECT remote_peer FROM users WHERE id = ?").get(userId) as
      | { remote_peer: string | null }
      | undefined;
    return row?.remote_peer ?? null;
  }

  /**
   * A handle for someone from another workspace that nobody here has: theirs
   * and a short form of their workspace's name, such as `nina.acme`, within
   * the handle rules, numbered if it is taken.
   */
  private remoteHandle(handle: string, workspace: string): string {
    const clean = (text: string) => text.toLowerCase().replace(/[^a-z0-9._-]+/g, "");
    const tag = clean(workspace.split(/\s+/)[0] ?? "").slice(0, 10) || "remote";
    const base = `${(clean(handle) || "someone").slice(0, 20)}.${tag}`;
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? base : `${base.slice(0, 32 - String(n).length - 1)}-${n}`;
      if (!this.store.people.handleTaken(candidate)) return candidate;
    }
  }
}
