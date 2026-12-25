import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Attachments whose file is gone from the workspace folder, or is not the
 * size the database says: lost to a disk fault, a restore from a partial
 * copy, or someone tidying the folder by hand. Each is found by its row,
 * then named by where it was posted, so an admin can tell its sender.
 */

/** Where an attachment was posted and by whom, for saying which one is gone. */
export interface AttachmentPlace {
  id: string;
  fileName: string;
  /** Null for an upload never attached to a message. */
  messageId: string | null;
  channelId: string;
  /** Null for a direct message, which has no name. */
  channelName: string | null;
  /** The sender's handle, or null if the account is gone. */
  uploader: string | null;
}

/** An attachment whose file is missing or the wrong size. */
export interface MissingAttachment extends AttachmentPlace {
  /** The size the database has for it. */
  bytes: number;
  /** The size of what is on disk, or null when nothing is. */
  foundBytes: number | null;
}

/** Where each of `ids` was posted, in the same order; an id with no row is left out. */
export function attachmentPlaces(db: DatabaseSync, ids: readonly string[]): AttachmentPlace[] {
  const row = db.prepare(
    `SELECT f.id, f.name AS fileName, f.message_id AS messageId, f.channel_id AS channelId,
            c.name AS channelName, c.type AS channelType, u.handle AS uploader
     FROM files f
     LEFT JOIN channels c ON c.id = f.channel_id
     LEFT JOIN users u ON u.id = f.user_id
     WHERE f.id = ?`,
  );
  return ids.flatMap((id) => {
    const found = row.get(id) as
      | (Omit<AttachmentPlace, "channelName"> & {
          channelName: string | null;
          channelType: string;
        })
      | undefined;
    if (!found) return [];
    const { channelType, ...place } = found;
    const named = channelType !== "dm" && channelType !== "group_dm" && place.channelName;
    return [{ ...place, channelName: named ? place.channelName : null }];
  });
}

/** The size of the regular file at `path`, or null when there is none. */
async function storedBytes(path: string): Promise<number | null> {
  try {
    const info = await lstat(path);
    return info.isFile() ? info.size : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Checks every attachment row of the workspace in `dataDir` against its file.
 * Read-only, so it can run beside the server.
 */
export async function findMissingAttachments(
  dataDir: string,
): Promise<{ checked: number; missing: MissingAttachment[] }> {
  const db = new DatabaseSync(join(dataDir, "workspace.db"), {
    readOnly: true,
  });
  try {
    const rows = db.prepare("SELECT id, size FROM files ORDER BY created_at, id").all() as {
      id: string;
      size: number;
    }[];
    const wrong = new Map<string, { bytes: number; foundBytes: number | null }>();
    for (const { id, size } of rows) {
      // A name that could leave the folder is not a file this server wrote.
      const found = /^[A-Za-z0-9_-]+$/.test(id)
        ? await storedBytes(join(dataDir, "files", id))
        : null;
      if (found !== size) wrong.set(id, { bytes: size, foundBytes: found });
    }
    const missing = attachmentPlaces(db, [...wrong.keys()]).map((place) => ({
      ...place,
      ...wrong.get(place.id)!,
    }));
    return { checked: rows.length, missing };
  } finally {
    db.close();
  }
}
