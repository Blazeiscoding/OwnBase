import { PICTURE_PREVIEW_TYPES, type ID } from "@ownbase/protocol";
import type { Api } from "./api.js";

/** A picture at most this large, and within a preview's size, is shown as it is. */
const SMALL_PICTURE_BYTES = 250 * 1024;

/**
 * Uploads one file to a conversation, and a JPEG, PNG or WebP picture with
 * its smaller copy (O22), made while the picture uploads, so a message shows
 * a picture without fetching the whole of it. A copy that cannot be made or
 * sent leaves the picture as it was, shown whole as before.
 */
export async function uploadWithPreview(
  api: Api,
  channelId: ID,
  file: File,
  opts: {
    onProgress?: (fraction: number) => void;
    /** The file is on the server; its smaller copy may still follow. */
    onArrived?: (id: ID) => void;
    signal?: AbortSignal;
  },
) {
  const preview = (PICTURE_PREVIEW_TYPES as readonly string[]).includes(file.type)
    ? import("./picturePreview.js")
        .then((m) => m.makePicturePreview(file, SMALL_PICTURE_BYTES))
        .catch(() => null)
    : null;
  const uploaded = await api.uploadFile(channelId, file, file.name, opts);
  opts.onArrived?.(uploaded.file.id);
  const made = await preview;
  if (!made) return uploaded;
  try {
    return await api.uploadFilePreview(uploaded.file.id, made, opts.signal);
  } catch {
    return uploaded;
  }
}
