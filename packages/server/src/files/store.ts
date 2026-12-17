import type { FileKind, FileMeta, ID, SharedFile, VoiceNote } from "@ownbase/protocol";
import { FILE_KIND_TYPES, FILE_KINDS, FILE_TYPE_MATCH, voiceNoteField } from "@ownbase/protocol";
import type { DatabaseSync } from "node:sqlite";
import { shape, type RowOf } from "../core/rows.js";
import { ulid } from "../ids.js";
import type { Store } from "../store.js";

export const fileRow = shape({
  id: "text",
  channel_id: "text",
  user_id: "text",
  message_id: "text?",
  name: "text",
  mime: "text",
  size: "number",
  width: "number?",
  height: "number?",
  /** A voice message's `VoiceNote` as JSON (K20); null for every other file. */
  voice: "text?",
  created_at: "number",
  /** The picture this file is the smaller copy of (O22); null for every other file. */
  preview_of: "text?",
  /** What a picture shows, in its sender's words; null when none was given. */
  description: "text?",
});

/** The columns a file's `FileMeta` is read from: its own, and its preview's (O22). */
export const fileMetaRow = fileRow
  .pick("id", "name", "mime", "size", "width", "height", "voice", "description")
  .with({ preview_id: "text?", preview_width: "number?", preview_height: "number?" });

/**
 * What `fileMetaRow` reads, from `files f` joined to its preview by
 * `PREVIEW_JOIN`: `SELECT ${FILE_META_COLUMNS} FROM files f ${PREVIEW_JOIN}`.
 */
export const FILE_META_COLUMNS = `f.id, f.name, f.mime, f.size, f.width, f.height, f.voice, f.description,
  p.id AS preview_id, p.width AS preview_width, p.height AS preview_height`;
export const PREVIEW_JOIN = "LEFT JOIN files p ON p.preview_of = f.id";

export function toFileMeta(r: RowOf<typeof fileMetaRow.columns>): FileMeta {
  const voice = voiceOf(r.voice);
  return {
    id: r.id,
    name: r.name,
    mime: r.mime,
    size: r.size,
    width: r.width,
    height: r.height,
    ...(voice ? { voice } : {}),
    ...(r.description !== null ? { description: r.description } : {}),
    ...(r.preview_id !== null && r.preview_width !== null && r.preview_height !== null
      ? { preview: { id: r.preview_id, width: r.preview_width, height: r.preview_height } }
      : {}),
  };
}

/** A stored voice note, or nothing for a file that is none or one that no longer reads as one. */
function voiceOf(stored: string | null): VoiceNote | null {
  if (stored === null) return null;
  try {
    const parsed = voiceNoteField.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const sharedFileRow = fileMetaRow.with({
  message_id: "text",
  channel_id: "text",
  thread_root_id: "text?",
  user_id: "text",
  created_at: "number",
});
const idRow = fileRow.pick("id");
const fileIdRow = shape({ file_id: "text" });
const deletionCountsRow = shape({
  waiting: "number",
  retrying: "number",
  rejected: "number",
  oldest: "number?",
});

/** Attachments: their rows, and the queue that removes their blobs. */
export class FileStore {
  private removalsQueued = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly store: Store,
  ) {}

  create(input: {
    id?: ID;
    channelId: ID;
    userId: ID;
    name: string;
    mime: string;
    size: number;
    width: number | null;
    height: number | null;
    /** Marks it a voice message (K20). */
    voice?: VoiceNote;
    /** What a picture shows, in its sender's words. */
    description?: string;
    /** When it was shared somewhere else, for a file brought in from another app. */
    createdAt?: number;
  }): FileMeta {
    const id = input.id ?? ulid();
    this.db
      .prepare(
        `INSERT INTO files (id, channel_id, user_id, name, mime, size, width, height, voice, description, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.channelId,
        input.userId,
        input.name,
        input.mime,
        input.size,
        input.width,
        input.height,
        input.voice ? JSON.stringify(input.voice) : null,
        input.description ?? null,
        input.createdAt ?? Date.now(),
      );
    return {
      id,
      name: input.name,
      mime: input.mime,
      size: input.size,
      width: input.width,
      height: input.height,
      ...(input.voice ? { voice: input.voice } : {}),
      ...(input.description ? { description: input.description } : {}),
    };
  }

  /**
   * A file and where it belongs. `previewOf` names the picture a preview
   * (O22) is the smaller copy of: one is only ever served as that picture's.
   */
  get(id: ID): (FileMeta & { channelId: ID; userId: ID; previewOf: ID | null }) | null {
    const r = fileMetaRow.with({ channel_id: "text", user_id: "text", preview_of: "text?" }).get(
      this.db.prepare(
        `SELECT ${FILE_META_COLUMNS}, f.channel_id, f.user_id, f.preview_of
         FROM files f ${PREVIEW_JOIN} WHERE f.id = ?`,
      ),
      id,
    );
    if (!r) return null;
    return {
      ...toFileMeta(r),
      channelId: r.channel_id,
      userId: r.user_id,
      previewOf: r.preview_of,
    };
  }

  /** A picture's preview as stored (O22), for serving it; null when it has none. */
  previewFile(fileId: ID): { id: ID; mime: string; size: number } | null {
    return (
      fileRow
        .pick("id", "mime", "size")
        .get(this.db.prepare("SELECT id, mime, size FROM files WHERE preview_of = ?"), fileId) ??
      null
    );
  }

  /**
   * Whether this account may give this file a preview (O22): its own picture,
   * uploaded and not yet sent, which is no preview and has none.
   */
  takesPreview(fileId: ID, userId: ID): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM files f
           WHERE f.id = ? AND f.user_id = ? AND f.message_id IS NULL AND f.preview_of IS NULL
             AND f.mime LIKE 'image/%'
             AND NOT EXISTS (SELECT 1 FROM files p WHERE p.preview_of = f.id)`,
        )
        .get(fileId, userId) !== undefined
    );
  }

  /**
   * Records a picture's preview (O22), in the picture's conversation and under
   * its name; false when the picture no longer takes one (`takesPreview`).
   */
  addPreview(input: {
    id: ID;
    fileId: ID;
    userId: ID;
    mime: string;
    size: number;
    width: number;
    height: number;
  }): boolean {
    if (!this.takesPreview(input.fileId, input.userId)) return false;
    this.db
      .prepare(
        `INSERT INTO files (id, channel_id, user_id, name, mime, size, width, height, created_at, preview_of)
         SELECT ?, channel_id, user_id, name, ?, ?, ?, ?, ?, id FROM files WHERE id = ?`,
      )
      .run(input.id, input.mime, input.size, input.width, input.height, Date.now(), input.fileId);
    return true;
  }

  /**
   * The files shared in conversations this account can read, for the file
   * browser (E7): on live messages, newest shared first. Message ids are
   * ordered by time, so the order walks `idx_files_message`; a message's
   * files follow by id. Narrowed by kind, by who shared, by conversation and
   * by every word of `q` in the name. Reading follows the download rule: a
   * public conversation, or one this account is in and is no guest.
   */
  listShared(
    userId: ID,
    query: {
      limit: number;
      cursor?: string;
      kind?: FileKind;
      userId?: ID;
      channelId?: ID;
      q?: string;
    },
  ): { files: SharedFile[]; nextCursor: string | null } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (this.store.people.isGuest(userId)) where.push("c.type = 'public'");
    else {
      where.push(
        `(c.type = 'public' OR EXISTS (SELECT 1 FROM channel_members cm
           WHERE cm.channel_id = c.id AND cm.user_id = ?))`,
      );
      params.push(userId);
    }
    if (query.kind) {
      // By `type:`'s patterns, so the browser and search agree on every file.
      const matching = (kind: Exclude<FileKind, "other">) => {
        const tests = FILE_KIND_TYPES[kind].flatMap((type) => [
          ...FILE_TYPE_MATCH[type].mime.map((mime) => ["lower(f.mime) LIKE ?", mime] as const),
          ...FILE_TYPE_MATCH[type].ext.map((ext) => ["lower(f.name) LIKE ?", `%.${ext}`] as const),
        ]);
        return {
          sql: `(${tests.map(([sql]) => sql).join(" OR ")})`,
          params: tests.map(([, v]) => v),
        };
      };
      // A file is of the first kind it matches: a picture is a picture,
      // whatever its name ends with.
      const kinds = FILE_KINDS.filter((kind) => kind !== "other");
      const at = query.kind === "other" ? kinds.length : kinds.indexOf(query.kind);
      const earlier = kinds.slice(0, at).map(matching);
      const own = query.kind === "other" ? null : matching(query.kind);
      if (own) {
        where.push(own.sql);
        params.push(...own.params);
      }
      for (const kind of earlier) {
        where.push(`NOT ${kind.sql}`);
        params.push(...kind.params);
      }
    }
    if (query.userId) {
      where.push("m.user_id = ?");
      params.push(query.userId);
    }
    if (query.channelId) {
      where.push("m.channel_id = ?");
      params.push(query.channelId);
    }
    for (const term of query.q?.split(/\s+/).filter(Boolean) ?? []) {
      where.push("f.name LIKE ? ESCAPE '\\'");
      params.push(`%${term.replaceAll(/[\\%_]/g, "\\$&")}%`);
    }
    if (query.cursor) {
      const [messageId, fileId] = query.cursor.split(":") as [string, string];
      where.push("(f.message_id < ? OR (f.message_id = ? AND f.id < ?))");
      params.push(messageId, messageId, fileId);
    }
    // CROSS JOIN keeps files the outer loop: left to choose, SQLite read every
    // message and sorted them all, where this stops once a page is full.
    const rows = sharedFileRow.all(
      this.db.prepare(
        `SELECT ${FILE_META_COLUMNS}, f.message_id,
                m.channel_id, m.thread_root_id, m.user_id, m.created_at
         FROM files f
         CROSS JOIN messages m ON m.id = f.message_id
         CROSS JOIN channels c ON c.id = m.channel_id
         ${PREVIEW_JOIN}
         WHERE f.message_id IS NOT NULL AND m.deleted_at IS NULL AND ${where.join(" AND ")}
         ORDER BY f.message_id DESC, f.id DESC LIMIT ?`,
      ),
      ...params,
      query.limit + 1,
    );
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      files: page.map((r) => ({
        file: toFileMeta(r),
        messageId: r.message_id,
        channelId: r.channel_id,
        threadRootId: r.thread_root_id,
        userId: r.user_id,
        sharedAt: r.created_at,
      })),
      nextCursor: rows.length > query.limit && last ? `${last.message_id}:${last.id}` : null,
    };
  }

  /**
   * One account's own uploads (F13): how many and how many bytes, on
   * messages still there wherever they were sent, and the `limit` largest in
   * conversations it can still read, by the download rule `listShared` keeps.
   * A file goes from both with its message. A picture's preview (O22) counts
   * in its bytes, as it does against the workspace's room.
   */
  ownUploads(userId: ID, limit: number): { count: number; bytes: number; largest: SharedFile[] } {
    const totals = shape({ count: "number", bytes: "number" }).get(
      this.db.prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(f.size + COALESCE(p.size, 0)), 0) AS bytes
         FROM files f JOIN messages m ON m.id = f.message_id ${PREVIEW_JOIN}
         WHERE f.user_id = ? AND m.deleted_at IS NULL`,
      ),
      userId,
    )!;
    const readable = this.store.people.isGuest(userId)
      ? "c.type = 'public'"
      : `(c.type = 'public' OR EXISTS (SELECT 1 FROM channel_members cm
           WHERE cm.channel_id = c.id AND cm.user_id = ?))`;
    const rows = sharedFileRow.all(
      this.db.prepare(
        `SELECT ${FILE_META_COLUMNS}, f.message_id,
                m.channel_id, m.thread_root_id, m.user_id, m.created_at
         FROM files f
         JOIN messages m ON m.id = f.message_id
         JOIN channels c ON c.id = m.channel_id
         ${PREVIEW_JOIN}
         WHERE f.user_id = ? AND m.deleted_at IS NULL AND ${readable}
         ORDER BY f.size DESC, f.id DESC LIMIT ?`,
      ),
      ...(this.store.people.isGuest(userId) ? [userId] : [userId, userId]),
      limit,
    );
    return {
      count: totals.count,
      bytes: totals.bytes,
      largest: rows.map((r) => ({
        file: toFileMeta(r),
        messageId: r.message_id,
        channelId: r.channel_id,
        threadRootId: r.thread_root_id,
        userId: r.user_id,
        sharedAt: r.created_at,
      })),
    };
  }

  /**
   * Binds uploads to their message. Only the uploader's own unattached files in
   * this channel, and none a scheduled message is holding unless it is that
   * scheduled message being delivered.
   */
  attach(
    fileIds: ID[],
    messageId: ID,
    channelId: ID,
    userId: ID,
    scheduledId: ID | null = null,
  ): boolean {
    const stmt = this.db.prepare(
      `UPDATE files SET message_id = ?
       WHERE id = ? AND user_id = ? AND channel_id = ? AND message_id IS NULL AND preview_of IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM scheduled_files sf WHERE sf.file_id = files.id AND sf.scheduled_id IS NOT ?
         )`,
    );
    for (const fileId of fileIds) {
      if (stmt.run(messageId, fileId, userId, channelId, scheduledId).changes !== 1) return false;
    }
    return true;
  }

  /** True when a scheduled message other than `except` is holding any of these files. */
  heldBySchedule(fileIds: ID[], except: ID | null = null): boolean {
    const stmt = this.db.prepare(
      "SELECT 1 FROM scheduled_files WHERE file_id = ? AND scheduled_id IS NOT ?",
    );
    return fileIds.some((id) => stmt.get(id, except) !== undefined);
  }

  /**
   * Uploads that were never attached to anything and are old enough to have
   * been given up on. An upload sits unattached for the moment between choosing
   * a file and sending it, so only age separates that from an abandoned draft.
   *
   * One a scheduled message holds is not given up on. A preview (O22) is
   * never sent itself: it goes with its picture.
   */
  abandonedIds(olderThan: number): ID[] {
    return idRow
      .all(
        this.db.prepare(
          `SELECT id FROM files WHERE message_id IS NULL AND preview_of IS NULL AND created_at < ?
           AND id NOT IN (SELECT file_id FROM scheduled_files)`,
        ),
        olderThan,
      )
      .map((row) => row.id);
  }

  /**
   * Of the blob ids given, the ones no `files` row knows about. A crash between
   * writing a blob and recording it leaves exactly this: bytes on disk that
   * count against the workspace but that nothing will ever ask to delete.
   */
  unknownIds(blobIds: ID[]): ID[] {
    if (blobIds.length === 0) return [];
    const known = new Set<string>();
    // Chunked: SQLite's variable limit is not large enough for a busy workspace.
    for (let i = 0; i < blobIds.length; i += 500) {
      const batch = blobIds.slice(i, i + 500);
      const placeholders = batch.map(() => "?").join(",");
      const rows = idRow.all(
        this.db.prepare(`SELECT id FROM files WHERE id IN (${placeholders})`),
        ...batch,
      );
      for (const row of rows) known.add(row.id);
    }
    return blobIds.filter((id) => !known.has(id));
  }

  /**
   * The size of every blob a `files` row names, previews (O22) among them, as
   * counted when it was written. No other table keeps bytes as blobs on disk:
   * profile pictures, emoji and link pictures are in the database itself.
   */
  blobSizes(): Map<ID, number> {
    const rows = fileRow.pick("id", "size").all(this.db.prepare("SELECT id, size FROM files"));
    return new Map(rows.map((row) => [row.id, row.size]));
  }

  /** File ids belonging to a message — used to delete blobs when the message goes. */
  idsForMessage(messageId: ID): ID[] {
    const rows = idRow.all(this.db.prepare("SELECT id FROM files WHERE message_id = ?"), messageId);
    return rows.map((r) => r.id);
  }

  delete(fileIds: ID[]): void {
    const stmt = this.db.prepare("DELETE FROM files WHERE id = ?");
    for (const id of fileIds) stmt.run(id);
  }

  /** Queues these files' blobs for removal, in the transaction that removed their rows. */
  queueDeletions(fileIds: ID[]): void {
    const stmt = this.db.prepare(
      "INSERT OR IGNORE INTO pending_file_deletions (file_id, queued_at) VALUES (?, ?)",
    );
    const now = Date.now();
    for (const id of fileIds) stmt.run(id, now);
    if (fileIds.length > 0) this.removalsQueued = true;
  }

  /** Whether removals were queued since this was last asked. */
  takeRemovalsQueued(): boolean {
    const queued = this.removalsQueued;
    this.removalsQueued = false;
    return queued;
  }

  /** Every removal still to do, set-aside ones included, oldest first. */
  pendingDeletions(): ID[] {
    return fileIdRow
      .all(
        this.db.prepare("SELECT file_id FROM pending_file_deletions ORDER BY queued_at, file_id"),
      )
      .map((row) => row.file_id);
  }

  /**
   * Removals due by `now`, in a stable order, at most `limit` (REV-02). One
   * that failed comes back only when its wait is over, so failures cannot
   * fill every page ahead of a removal that would succeed.
   */
  dueDeletions(now: number, limit: number): ID[] {
    return fileIdRow
      .all(
        this.db.prepare(
          `SELECT file_id FROM pending_file_deletions
           WHERE rejected = 0 AND next_attempt_at <= ?
           ORDER BY next_attempt_at, file_id LIMIT ?`,
        ),
        now,
        limit,
      )
      .map((row) => row.file_id);
  }

  completeDeletion(fileId: ID): void {
    this.db.prepare("DELETE FROM pending_file_deletions WHERE file_id = ?").run(fileId);
  }

  /** Waits longer after each failure: a minute, five, thirty, then two hours. */
  static readonly DELETION_RETRY_MS = [60_000, 300_000, 1_800_000, 7_200_000];

  /** A removal that failed; it is tried again later, and the rest go on. */
  deferDeletion(fileId: ID, now: number): void {
    const row = shape({ attempts: "number" }).get(
      this.db.prepare("SELECT attempts FROM pending_file_deletions WHERE file_id = ?"),
      fileId,
    );
    if (!row) return;
    const waits = FileStore.DELETION_RETRY_MS;
    const wait = waits[Math.min(row.attempts, waits.length - 1)]!;
    this.db
      .prepare(
        "UPDATE pending_file_deletions SET attempts = attempts + 1, next_attempt_at = ? WHERE file_id = ?",
      )
      .run(now + wait, fileId);
  }

  /** A removal that can never succeed: set aside, never tried again, still counted. */
  rejectDeletion(fileId: ID): void {
    this.db.prepare("UPDATE pending_file_deletions SET rejected = 1 WHERE file_id = ?").run(fileId);
  }

  /** How attachment removal stands, in counts and times only. */
  deletionCounts(): {
    waiting: number;
    retrying: number;
    rejected: number;
    oldestQueuedAt: number | null;
  } {
    const row = deletionCountsRow.get(
      this.db.prepare(
        `SELECT COUNT(*) FILTER (WHERE rejected = 0 AND attempts = 0) AS waiting,
                COUNT(*) FILTER (WHERE rejected = 0 AND attempts > 0) AS retrying,
                COUNT(*) FILTER (WHERE rejected = 1) AS rejected,
                MIN(queued_at) FILTER (WHERE rejected = 0) AS oldest
         FROM pending_file_deletions`,
      ),
    )!;
    return {
      waiting: row.waiting,
      retrying: row.retrying,
      rejected: row.rejected,
      oldestQueuedAt: row.oldest,
    };
  }

  /** True when every id is one of this user's own unattached uploads in this channel, and no preview. */
  unattached(fileIds: ID[], channelId: ID, userId: ID): boolean {
    const stmt = this.db.prepare(
      `SELECT 1 FROM files
       WHERE id = ? AND user_id = ? AND channel_id = ? AND message_id IS NULL AND preview_of IS NULL`,
    );
    return fileIds.every((id) => stmt.get(id, userId, channelId) !== undefined);
  }
}
