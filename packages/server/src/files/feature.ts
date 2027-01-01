import {
  endpoints,
  PICTURE_PREVIEW_HEIGHT,
  PICTURE_DESCRIPTION_MAX,
  PICTURE_PREVIEW_MAX_BYTES,
  PICTURE_PREVIEW_WIDTH,
  playsInline,
  voiceNoteField,
  type FileMeta,
  type ID,
  type VoiceNote,
} from "@ownbase/protocol";
import type { MultipartFile } from "@fastify/multipart";
import type { FastifyReply, FastifyRequest } from "fastify";
import { createWriteStream } from "node:fs";
import { open, stat, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { BackupManifest } from "../backups/backup.js";
import { requireChannelAccess, type ServerContext } from "../core/context.js";
import { makePrivateDir } from "../core/ownership.js";
import { HttpError } from "../httpError.js";
import { ulid } from "../ids.js";
import { imageSize, imageTypeOf } from "../imageSize.js";
import { DiskFloor, StorageBudget, syncFolder } from "../storageBudget.js";
import {
  bytesInMemory,
  locatedFormatOf,
  removeLocation,
  removeLocationFromFile,
} from "./photoLocation.js";

/** Upload size limit when the host sets none: 100 MB. */
export const maxFileSizeOf = (opts: { maxFileSize?: number }) =>
  opts.maxFileSize ?? 100 * 1024 * 1024;

/** Attachments: uploading, downloading and listing them, and removing their blobs once nothing needs them. */
export function registerFiles(ctx: ServerContext) {
  const { opts, app, store, route, requireUser, ticketFor, mediaTicketFor, ration } = ctx;
  const { background, lifecycle } = ctx;
  const maxFileSize = maxFileSizeOf(opts);

  // Uploads live beside the database so one folder is the whole workspace.
  const filesDir = opts.dataDir === ":memory:" ? null : join(opts.dataDir, "files");
  if (filesDir) makePrivateDir(filesDir);
  const blobPath = (fileId: string) => join(filesDir!, fileId);
  const storage = new StorageBudget(
    filesDir,
    opts.maxStorageBytes || null,
    filesDir && opts.minFreeDiskBytes !== 0 ? new DiskFloor(filesDir, opts.minFreeDiskBytes) : null,
    filesDir ? store.files.blobSizes() : undefined,
  );
  const abandonedUploadTtlMs = opts.abandonedUploadTtlMs ?? 24 * 3600_000;

  /** Removals taken per turn; a full page means more may be due, taken on the next turn. */
  const FILE_CLEANUP_PAGE = 100;
  let fileCleanup: Promise<void> | null = null;
  /**
   * While a backup copies attachments, scheduled or for the owner to
   * download, none is removed, so a blob its snapshot names is still there
   * when the copy reaches it. Removals wait in their queue and go when the
   * last copy running ends.
   */
  let backupsCopying = 0;
  /**
   * Removes the blobs of committed deletions due by `now`, a page at a time
   * (REV-02). One that fails waits longer each time while the rest go on, so
   * a few that cannot be removed never hold back the many that can, and a
   * full page is followed by the next on a later turn rather than fifteen
   * seconds on. A name this server never gives a file is set aside for good,
   * still counted. Storage stays counted until a blob is actually gone.
   */
  const flushFileDeletions = (now = Date.now()): Promise<void> => {
    if (fileCleanup) return fileCleanup;
    if (backupsCopying > 0) return Promise.resolve();
    let more = false;
    fileCleanup = (async () => {
      const due = store.files.dueDeletions(now, FILE_CLEANUP_PAGE);
      more = due.length === FILE_CLEANUP_PAGE;
      for (const id of due) {
        if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) {
          app.log.error({ fileId: id }, "invalid attachment cleanup id; set aside");
          store.files.rejectDeletion(id);
          continue;
        }
        try {
          if (filesDir) await unlink(blobPath(id));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
            app.log.warn({ fileId: id, err }, "attachment cleanup deferred");
            store.files.deferDeletion(id, Date.now());
            continue;
          }
        }
        store.files.completeDeletion(id);
        storage.release(id);
      }
    })()
      .catch((err) => {
        more = false;
        app.log.error({ err }, "attachment cleanup failed; pending work retained");
      })
      .finally(() => {
        fileCleanup = null;
        if (more) nextCleanupPage(now);
      });
    return fileCleanup;
  };
  const nextCleanupPage = lifecycle.laterTurn((after: number) =>
    background.run("attachment cleanup", () => flushFileDeletions(Math.max(after, Date.now()))),
  );

  /**
   * Frees uploads nobody ever sent. Without this an attachment chosen and then
   * thought better of holds its bytes for the life of the workspace, which the
   * storage cap turns from untidy into a workspace that slowly fills up.
   */
  const expireAbandonedUploads = (): number => {
    const ids = store.files.abandonedIds(Date.now() - abandonedUploadTtlMs);
    if (ids.length === 0) return 0;
    store.transaction(() => {
      store.files.delete(ids);
      store.files.queueDeletions(ids);
    });
    app.log.info({ count: ids.length }, "expired abandoned uploads");
    return ids.length;
  };

  /**
   * Blobs on disk that no `files` row accounts for. A process killed between
   * writing the bytes and recording them leaves one behind: it counts against
   * the workspace cap, and without this nothing would ever ask to delete it.
   *
   * Safe only before uploads can start, since a blob being written right now
   * has no row yet either. It runs once, at startup, for that reason.
   */
  const reconcileOrphanedBlobs = (): number => {
    if (!filesDir) return 0;
    const orphans = store.files.unknownIds(storage.storedIds());
    if (orphans.length === 0) return 0;
    // Through the usual queue, so a blob that will not delete is retried rather
    // than lost track of, and its bytes are released when it really goes.
    store.files.queueDeletions(orphans);
    app.log.warn({ count: orphans.length }, "queued orphaned attachment blobs");
    return orphans.length;
  };

  route(endpoints.storageUsage, async () => {
    return {
      usedBytes: storage.usedBytes,
      limitBytes: storage.limitBytes,
      maxFileBytes: maxFileSize,
      availableBytes:
        storage.limitBytes === null ? null : Math.max(0, storage.limitBytes - storage.usedBytes),
    };
  });

  route(endpoints.myStorageUsage, async ({ user: me }) => {
    const own = store.files.ownUploads(me.id, 5);
    const { limitBytes, usedBytes } = storage;
    return {
      fileCount: own.count,
      usedBytes: own.bytes,
      largest: own.largest,
      maxFileBytes: maxFileSize,
      workspaceRoom:
        limitBytes === null
          ? null
          : usedBytes >= limitBytes
            ? "full"
            : usedBytes >= limitBytes * 0.8
              ? "low"
              : "plenty",
    };
  });

  /**
   * Writes an upload's bytes to a new blob, counting each against the
   * workspace's room and `limit` as it comes, then runs `record` on its size
   * and first 64 KiB. Removes the blob again when anything fails.
   */
  const receive = async <T>(
    file: NodeJS.ReadableStream & { truncated?: boolean },
    limit: number,
    record: (id: ID, size: number, header: Buffer) => T,
  ): Promise<T> => {
    const id = ulid();
    let size = 0;
    let headerSize = 0;
    const header: Buffer[] = [];
    const tooLarge = () =>
      new HttpError(413, "file_too_large", `Files must be smaller than ${limit} bytes.`);
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        if (size + chunk.length > limit) {
          done(tooLarge());
          return;
        }
        if (!storage.reserve(id, chunk.length)) {
          done(
            new HttpError(
              507,
              "storage_quota_exceeded",
              "The workspace has no room left for files. Ask whoever hosts it to free space or raise the limit.",
            ),
          );
          return;
        }
        size += chunk.length;
        if (headerSize < 64 * 1024) {
          const part = Buffer.from(chunk.subarray(0, 64 * 1024 - headerSize));
          header.push(part);
          headerSize += part.length;
        }
        done(null, chunk);
      },
    });
    try {
      // The bytes, then the file's name, reach the disk before its row is recorded.
      await pipeline(file, meter, createWriteStream(blobPath(id), { flags: "wx", flush: true }));
      if (file.truncated) throw tooLarge();
      let head: Buffer = Buffer.concat(header);
      // Where a photo was taken goes before anyone can download it; its size stays.
      if (locatedFormatOf(head) && (await removeLocationFromFile(blobPath(id))))
        head = await readHead(blobPath(id), head.length);
      await syncFolder(filesDir!);
      return record(id, size, head);
    } catch (err) {
      try {
        await unlink(blobPath(id));
        storage.release(id);
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code === "ENOENT") storage.release(id);
        else store.files.queueDeletions([id]);
      }
      throw err;
    }
  };

  route(endpoints.uploadFile, async ({ req, user: me, params }) => {
    ration("upload", me.id);
    const channel = requireChannelAccess(store, params.id, me);
    if (!filesDir) throw new HttpError(501, "uploads_disabled");

    return withUploadedFile(req, (part) => {
      const voice = voiceNoteOf(part.fields.voice, part.mimetype);
      const description = pictureDescriptionOf(part.fields.description, part.mimetype);

      return receive(part.file, maxFileSize, (id, size, header) => {
        // Upload streaming yields; access may have been revoked while bytes arrived.
        requireUser(req);
        requireChannelAccess(store, channel.id, me);
        const dims = part.mimetype.startsWith("image/") ? imageSize(header) : null;
        const file = store.files.create({
          id,
          channelId: channel.id,
          userId: me.id,
          name: part.filename.slice(0, 255),
          mime: part.mimetype,
          size,
          width: dims?.width ?? null,
          height: dims?.height ?? null,
          ...(voice ? { voice } : {}),
          ...(description ? { description } : {}),
        });
        return { file };
      });
    });
  });

  /**
   * A picture's preview (O22), for its uploader before it is sent. The server
   * reads only its header: it must be a JPEG, PNG or WebP within the preview's
   * size, whatever it was said to be. The picture's own checks apply again
   * once the bytes are in, since they arrived over time.
   */
  route(endpoints.uploadFilePreview, async ({ req, user: me, params }) => {
    ration("upload", me.id);
    if (!filesDir) throw new HttpError(501, "uploads_disabled");
    const original = store.files.get(params.id);
    if (!original || !store.files.takesPreview(original.id, me.id))
      throw new HttpError(404, "file_not_found");
    requireChannelAccess(store, original.channelId, me);

    return withUploadedFile(req, (part) =>
      receive(part.file, PICTURE_PREVIEW_MAX_BYTES, (id, size, header) => {
        requireUser(req);
        requireChannelAccess(store, original.channelId, me);
        const type = imageTypeOf(header);
        const dims = type && type !== "image/gif" ? imageSize(header) : null;
        if (
          !type ||
          !dims ||
          dims.width > PICTURE_PREVIEW_WIDTH ||
          dims.height > PICTURE_PREVIEW_HEIGHT
        )
          throw new HttpError(
            400,
            "invalid_preview",
            `A preview is a JPEG, PNG or WebP of at most ${PICTURE_PREVIEW_WIDTH} by ${PICTURE_PREVIEW_HEIGHT}.`,
          );
        const added = store.files.addPreview({
          id,
          fileId: original.id,
          userId: me.id,
          mime: type,
          size,
          width: dims.width,
          height: dims.height,
        });
        if (!added) throw new HttpError(404, "file_not_found");
        return { file: store.files.get(original.id)! };
      }),
    );
  });

  /**
   * A file attached and then removed before it was sent. Everything it must
   * not take is told apart in one place and answered alike, so an id says
   * nothing about a file that is not the asker's to remove.
   */
  route(endpoints.removeUpload, async ({ user: me, params }) => {
    const file = store.files.get(params.id);
    if (
      !file ||
      !store.files.unattached([file.id], file.channelId, me.id) ||
      store.files.heldBySchedule([file.id])
    )
      throw new HttpError(404, "file_not_found");
    store.transaction(() => {
      store.files.delete([file.id]);
      store.files.queueDeletions([file.id]);
    });
    await flushFileDeletions();
    return { ok: true as const };
  });

  route(endpoints.listSharedFiles, async ({ user: me, query }) => {
    return store.files.listShared(me.id, query);
  });

  /** A file whose bytes are whole on disk, for whoever may still read it; 404 otherwise. */
  const ticketableFile = async (req: FastifyRequest, me: { id: ID }, id: ID) => {
    const file = store.files.get(id);
    if (!file || file.previewOf || !filesDir || !store.canAccess(file.channelId, me.id)) {
      throw new HttpError(404, "file_not_found");
    }
    try {
      const stored = await stat(blobPath(file.id));
      if (!stored.isFile() || stored.size !== file.size) throw new Error("file unavailable");
    } catch {
      throw new HttpError(404, "file_not_found");
    }
    // Disk access yields; issue nothing if the session or file disappeared.
    requireUser(req);
    if (!store.files.get(file.id) || !store.canAccess(file.channelId, me.id)) {
      throw new HttpError(404, "file_not_found");
    }
    return file;
  };

  route(endpoints.fileDownloadToken, async ({ req, reply, user: me, params }) => {
    const file = await ticketableFile(req, me, params.id);
    reply.header("cache-control", "no-store");
    return ticketFor(req, me, endpoints.file, { id: file.id });
  });

  route(endpoints.fileMediaToken, async ({ req, reply, user: me, params }) => {
    const file = await ticketableFile(req, me, params.id);
    // Only a video plays by its address; anything else is fetched or saved.
    if (!playsInline(file.mime)) throw new HttpError(404, "file_not_found");
    reply.header("cache-control", "no-store");
    return mediaTicketFor(req, me, endpoints.file, { id: file.id });
  });

  /**
   * Sends a blob of `file`'s, its own or its preview's, to whoever may still
   * read `file` once the disk has answered. A preview has no check of its
   * own: it is served only as its picture's, so only to whoever can open that.
   * One range of it may be asked for (a video seeking); access is checked on
   * every request all the same.
   */
  const sendBlob = async (
    req: FastifyRequest,
    reply: FastifyReply,
    file: { id: ID; channelId: ID; name: string },
    blob: { id: ID; mime: string; size: number },
    disposition: "inline" | "attachment",
  ) => {
    let handle;
    try {
      handle = await open(blobPath(blob.id), "r");
      const stored = await handle.stat();
      if (!stored.isFile() || stored.size !== blob.size) throw new Error("file unavailable");
      // Disk access yields; sign-out, deletion or private-room departure may have happened.
      const current = requireUser(req);
      if (!store.files.get(file.id) || !store.canAccess(file.channelId, current.id))
        throw new Error("file access changed");
    } catch {
      await handle?.close();
      throw new HttpError(404, "file_not_found");
    }
    return sendOpenBlob(req, reply, handle, blob, file.name, disposition);
  };

  route(endpoints.file, async ({ req, reply, params, query, user }) => {
    const file = store.files.get(params.id);
    if (!file || file.previewOf || !filesDir || !store.canAccess(file.channelId, user.id)) {
      throw new HttpError(404, "file_not_found");
    }
    // A download ticket saves the file; the session header, or a media ticket, opens it in place.
    return sendBlob(req, reply, file, file, query.download === undefined ? "inline" : "attachment");
  });

  route(endpoints.filePreview, async ({ req, reply, params, user }) => {
    const file = store.files.get(params.id);
    if (!file || file.previewOf || !filesDir || !store.canAccess(file.channelId, user.id)) {
      throw new HttpError(404, "file_not_found");
    }
    const preview = store.files.previewFile(file.id);
    if (!preview) throw new HttpError(404, "file_not_found");
    return sendBlob(req, reply, file, preview, "inline");
  });

  lifecycle.onDrain(() => flushFileDeletions());
  // A change that removed files, such as a message with attachments, has its blobs removed once it commits.
  ctx.onPublished(() => {
    if (store.files.takeRemovalsQueued()) background.run("attachment cleanup", flushFileDeletions);
  });

  // Each queue on its own, so one failing neither stops the server starting nor skips the others.
  lifecycle.onStart(() => {
    background.run("orphaned attachments", reconcileOrphanedBlobs);
    background.run("abandoned uploads", expireAbandonedUploads);
    background.run("attachment cleanup", flushFileDeletions);
    lifecycle.every(15_000, () => background.run("attachment cleanup", flushFileDeletions));
  });
  lifecycle.hourly(() => {
    background.maintain("abandoned uploads", () => {
      if (expireAbandonedUploads() > 0) void flushFileDeletions();
    });
  });

  /**
   * Keeps a file the server made itself, such as call notes, as an upload is
   * kept: counted against storage, waiting to be attached. Null when files
   * are not kept here, it is too large, or there is no room.
   */
  const keepCopy = async (input: {
    channelId: ID;
    userId: ID;
    name: string;
    mime: string;
    voice?: VoiceNote;
    bytes: Buffer;
  }): Promise<FileMeta | null> => {
    if (!filesDir || input.bytes.length > maxFileSize) return null;
    // A server that kept the place a photo was taken still sends it; it stops here.
    await removeLocation(bytesInMemory(input.bytes));
    const id = ulid();
    if (!storage.reserve(id, input.bytes.length)) return null;
    try {
      await writeFile(blobPath(id), input.bytes, { flag: "wx", flush: true });
      await syncFolder(filesDir);
    } catch (err) {
      storage.release(id);
      throw err;
    }
    const dims = input.mime.startsWith("image/")
      ? imageSize(input.bytes.subarray(0, 64 * 1024))
      : null;
    return store.files.create({
      id,
      channelId: input.channelId,
      userId: input.userId,
      name: input.name.slice(0, 255),
      mime: input.mime,
      size: input.bytes.length,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      ...(input.voice ? { voice: input.voice } : {}),
    });
  };

  /**
   * Keeps a file from the other server of a shared channel (K32) as its bytes
   * arrive, as an upload is kept: written to disk as they come, counted
   * against storage, cut off past `size`, the size it was said to be, and
   * left waiting to be attached. Null when files are not kept here, it is
   * larger than this server takes, or there is no room; a copy that stops
   * part way, or comes short or long, leaves nothing behind and rejects.
   */
  const keepStream = async (input: {
    channelId: ID;
    userId: ID;
    name: string;
    mime: string;
    voice?: VoiceNote;
    size: number;
    body: NodeJS.ReadableStream;
  }): Promise<FileMeta | null> => {
    if (!filesDir || input.size > maxFileSize) {
      (input.body as Readable).destroy?.();
      return null;
    }
    try {
      return await receive(input.body, input.size, (id, size, header) => {
        if (size !== input.size) throw new Error("the copy was shorter than its file");
        const dims = input.mime.startsWith("image/") ? imageSize(header) : null;
        return store.files.create({
          id,
          channelId: input.channelId,
          userId: input.userId,
          name: input.name.slice(0, 255),
          mime: input.mime,
          size,
          width: dims?.width ?? null,
          height: dims?.height ?? null,
          ...(input.voice ? { voice: input.voice } : {}),
        });
      });
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 507) return null;
      throw err;
    }
  };

  /**
   * A stored file's bytes as a stream from disk, with their size; null when
   * they are not whole, or for a preview (O22), which goes nowhere without its
   * picture. The stream closes the file once read or destroyed.
   */
  const openBlob = async (fileId: ID): Promise<{ stream: Readable; size: number } | null> => {
    const file = store.files.get(fileId);
    if (!file || file.previewOf || !filesDir) return null;
    let handle;
    try {
      handle = await open(blobPath(file.id), "r");
      const stored = await handle.stat();
      if (!stored.isFile() || stored.size !== file.size) throw new Error("file unavailable");
    } catch {
      await handle?.close();
      return null;
    }
    return { stream: handle.createReadStream(), size: file.size };
  };

  return {
    storage,
    maxFileSize,
    keepCopy,
    keepStream,
    openBlob,
    flushFileDeletions,
    expireAbandonedUploads,
    /**
     * Takes a backup with removals held. A page of removals already under way
     * is left to finish: its rows went in the transaction that queued them, so
     * the snapshot taken after this cannot name its blobs.
     */
    holdingRemovals:
      (take: (out: string, signal: AbortSignal) => Promise<BackupManifest>) =>
      async (out: string, signal: AbortSignal) => {
        backupsCopying++;
        try {
          return await take(out, signal);
        } finally {
          backupsCopying--;
          background.run("attachment cleanup", flushFileDeletions);
        }
      },
  };
}

export type Files = ReturnType<typeof registerFiles>;

/** The first `length` bytes of the file at `path`. */
async function readHead(path: string, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(length);
    const { bytesRead } = await handle.read(head, 0, length, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * Runs `take` on the one file an upload carries. When the upload is refused
 * part way, the rest of its body is read and thrown away: a browser looks at
 * the answer only once the whole file has gone, so with nobody reading it both
 * sides waited, for minutes. Node does the same by itself for a request refused
 * before its body is touched. The limits on how long a body may take still end
 * one that comes too slowly.
 */
async function withUploadedFile<T>(
  req: FastifyRequest,
  take: (part: MultipartFile) => Promise<T>,
): Promise<T> {
  try {
    const part = await req.file();
    if (!part) throw new HttpError(400, "no_file");
    return await take(part);
  } catch (err) {
    // Off the multipart parser first, which may be holding the body back.
    req.raw.unpipe();
    req.raw.resume();
    throw err;
  }
}

/**
 * Answers with an open blob, whole or the one range asked for. A member can
 * lose access after a download, so nothing is stored: a fresh request must
 * reach the server for the current session and permissions to be checked.
 * Whatever a file holds, opened in place as a page it may run nothing, load
 * nothing and reach nothing: a sandbox with no source allowed. A download
 * (attachment) keeps the server's usual policy instead, because some browsers
 * refuse to save a file from a sandboxed document, and the web app saves a
 * large file by loading its download address in a hidden frame.
 */
function sendOpenBlob(
  req: FastifyRequest,
  reply: FastifyReply,
  handle: FileHandle,
  blob: { mime: string; size: number },
  name: string,
  disposition: "inline" | "attachment",
) {
  reply
    .header("content-type", blob.mime)
    .header("x-content-type-options", "nosniff")
    .header("cache-control", "no-store")
    .header("referrer-policy", "no-referrer")
    .header("accept-ranges", "bytes")
    .header("content-disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`);
  if (disposition === "inline")
    reply.header("content-security-policy", FILE_CONTENT_SECURITY_POLICY);
  const range = byteRange(req.headers.range, req.headers["if-range"] !== undefined, blob.size);
  if (range === "unsatisfiable") {
    void handle.close();
    return reply.status(416).header("content-range", `bytes */${blob.size}`).send();
  }
  if (!range)
    return reply.header("content-length", String(blob.size)).send(handle.createReadStream());
  return reply
    .status(206)
    .header("content-range", `bytes ${range.start}-${range.end}/${blob.size}`)
    .header("content-length", String(range.end - range.start + 1))
    .send(handle.createReadStream({ start: range.start, end: range.end }));
}

/** What a file opened as a page may do: nothing. */
export const FILE_CONTENT_SECURITY_POLICY = "sandbox; default-src 'none'";

/**
 * The one range of bytes a `Range` header asks for, in a file of `size`
 * bytes: null for the whole file (none asked, several asked, one this server
 * does not read, or an `If-Range` it cannot check, since it gives no
 * validators), or "unsatisfiable" when the range starts past the end.
 */
export function byteRange(
  header: string | undefined,
  conditional: boolean,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!header || conditional) return null;
  // The unit is case-insensitive (RFC 9110), so `Bytes=0-9` is read too.
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  if (last !== "" && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end };
}

/**
 * The `voice` form field that marks an upload a voice message (K20), sent
 * before the file so it is read before the bytes. Only sound can be one.
 */
/**
 * A picture's description from the upload's `description` field, sent ahead
 * of the bytes; null when there is none or it is only spaces.
 */
function pictureDescriptionOf(field: unknown, mime: string): string | null {
  if (field === undefined) return null;
  const value =
    typeof field === "object" && field !== null && "value" in field && !Array.isArray(field)
      ? (field as { value: unknown }).value
      : undefined;
  if (typeof value !== "string")
    throw new HttpError(400, "invalid_description", "A description is words.");
  const words = value.trim();
  if (!words) return null;
  if (!mime.toLowerCase().startsWith("image/"))
    throw new HttpError(400, "invalid_description", "Only a picture takes a description.");
  if (words.length > PICTURE_DESCRIPTION_MAX)
    throw new HttpError(
      400,
      "invalid_description",
      `A description can be up to ${PICTURE_DESCRIPTION_MAX} characters.`,
    );
  return words;
}

function voiceNoteOf(field: unknown, mime: string): VoiceNote | null {
  if (field === undefined) return null;
  const value =
    typeof field === "object" && field !== null && "value" in field && !Array.isArray(field)
      ? (field as { value: unknown }).value
      : undefined;
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : undefined;
  } catch {
    parsed = undefined;
  }
  const voice = voiceNoteField.safeParse(parsed);
  if (!voice.success)
    throw new HttpError(400, "invalid_voice", "A voice message needs its length and waveform.");
  if (!mime.toLowerCase().startsWith("audio/"))
    throw new HttpError(400, "invalid_voice", "Only a sound file can be a voice message.");
  return voice.data;
}
