import { endpoints, type ID } from "@ownbase/protocol";
import { fileRefusal } from "./answers.js";
import { uploadWithPreview } from "./pictureUpload.js";
import { isSignedOut } from "./selectors.js";
import { ApiError } from "./transport.js";
import type { WorkspaceClient } from "./workspace.js";
import type { WorkspaceState } from "./workspaceState.js";

/** The first wait before asking again to delete a file; each next one is twice as long. */
const DELETE_AGAIN_MS = 5_000;
const DELETE_AGAIN_MAX_MS = 60_000;

interface Upload {
  channelId: ID;
  /** "failed" was lost on the way: it goes again after a reconnect, or as its message is sent. */
  state: "waiting" | "going" | "failed" | "refused" | "done";
  /** Its message is being sent or scheduled now, so nothing holds it back. */
  wanted: boolean;
  fraction: number;
  heard: ((fraction: number) => void) | null;
  /** The file's id once all of it is on the server, before its smaller copy is. */
  arrived: ID | null;
  /** Removed once all its bytes had gone, so its id is still to come. */
  dropped: boolean;
  stop: AbortController | null;
  result: Promise<ID>;
  /** Why the workspace would not take it, told at the file. */
  refusal: ApiError | null;
  /** The refusal reached whoever sent or scheduled it: asking once more uploads again. */
  told: boolean;
}

/** Refusals that sending the same file again would meet again. */
function refusalOf(error: unknown): ApiError | null {
  if (!(error instanceof ApiError)) return null;
  return fileRefusal(error) || error.code === "upload_timeout" ? error : null;
}

const isOver = (status: WorkspaceState["status"]) => status === "closed" || isSignedOut(status);

/**
 * Uploads files from the moment they are attached, one at a time, so a message
 * sent some words later has little or nothing left to wait for. Loaded with
 * the first attached file; from then on every file goes through here, and one
 * file is uploaded once however often its message is tried.
 *
 * Files nobody has sent yet make way: they start only while connected, outside
 * a call, and while no sent message's file is going. A file being sent never
 * waits for one that is not: it goes at once, beside it.
 */
export class EarlyUploads {
  private readonly known = new WeakMap<File, Upload>();
  /** Those still to finish, oldest first. */
  private readonly open = new Map<File, Upload>();
  private readonly going = new Set<Upload>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly client: WorkspaceClient) {
    client.store.subscribe((now, before) => {
      if (now.status === before.status && !now.huddle === !before.huddle) return;
      if (now.status === "online" && before.status !== "online")
        for (const upload of this.open.values())
          if (upload.state === "failed") upload.state = "waiting";
      this.makeWay();
      this.next();
    });
  }

  /** A file was attached in this conversation. Told again, it changes nothing. */
  attach(channelId: ID, file: File): void {
    if (this.known.has(file)) return;
    this.add(channelId, file);
    this.next();
  }

  has(file: File): boolean {
    return this.known.has(file);
  }

  /**
   * The file's id, for the message that is being sent or scheduled with it:
   * from the upload begun as it was attached, or uploaded now. A refusal it
   * already met is thrown as it is, once, without sending the file again.
   */
  async take(
    channelId: ID,
    file: File,
    opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ): Promise<ID> {
    const { onProgress, signal } = opts;
    const before = this.known.get(file);
    const upload = before?.channelId === channelId ? before : this.add(channelId, file);
    if (upload.refusal && !upload.told) {
      upload.told = true;
      throw upload.refusal;
    }
    upload.wanted = true;
    upload.heard = onProgress ?? null;
    if (upload.state === "going") onProgress?.(upload.fraction);
    else if (upload.state !== "done") this.start(file, upload);
    try {
      return await (signal ? unlessStopped(upload.result, signal) : upload.result);
    } finally {
      upload.wanted = false;
      this.makeWay();
    }
  }

  /** The file is no longer to be sent: stops its upload, and deletes what the server has of it. */
  drop(file: File): void {
    const upload = this.known.get(file);
    if (!upload) return;
    this.forget(file);
    if (upload.arrived) {
      upload.stop?.abort();
      void this.remove(upload.arrived);
    }
    // Stopped now, a file whose last byte has gone would arrive with nobody knowing its id.
    else if (upload.fraction === 1) upload.dropped = true;
    else upload.stop?.abort();
  }

  /** Its id is no use any more: sending the file again uploads it again. */
  forget(file: File): void {
    this.known.delete(file);
    this.open.delete(file);
  }

  /** Why the workspace would not take this file; null while nothing is wrong. */
  readonly refusalOf = (file: File): ApiError | null => this.known.get(file)?.refusal ?? null;

  /** Tells `listener` of refusals coming and going. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private add(channelId: ID, file: File): Upload {
    const upload: Upload = {
      channelId,
      state: "waiting",
      wanted: false,
      fraction: 0,
      heard: null,
      arrived: null,
      dropped: false,
      stop: null,
      result: Promise.reject(new ApiError(0, "aborted")),
      refusal: null,
      told: false,
    };
    upload.result.catch(() => {});
    this.known.set(file, upload);
    this.open.set(file, upload);
    return upload;
  }

  /** Whether files nobody has sent may go now. */
  private mayStart(): boolean {
    const { status, huddle } = this.client.state;
    return status === "online" && !huddle && this.going.size === 0;
  }

  private next(): void {
    if (!this.mayStart()) return;
    for (const [file, upload] of this.open) {
      if (upload.state !== "waiting") continue;
      this.start(file, upload);
      return;
    }
  }

  private start(file: File, upload: Upload): void {
    const stop = new AbortController();
    upload.state = "going";
    upload.stop = stop;
    upload.fraction = 0;
    this.refused(upload, null);
    this.going.add(upload);
    // Held back meanwhile (`makeWay`), its end says nothing about a later try.
    const settle = (state: Upload["state"]) => {
      if (upload.stop !== stop) return;
      upload.state = state;
      upload.stop = null;
      this.going.delete(upload);
      if (state !== "failed") this.open.delete(file);
      // After whoever waits for this file has started the next one of its message.
      setTimeout(() => this.next());
    };
    upload.result = uploadWithPreview(this.client.api, upload.channelId, file, {
      signal: stop.signal,
      onProgress: (fraction) => {
        if (upload.stop !== stop) return;
        upload.fraction = fraction;
        upload.heard?.(fraction);
      },
      onArrived: (id) => {
        upload.arrived = id;
        if (!upload.dropped) return;
        stop.abort();
        void this.remove(id);
      },
    }).then(
      ({ file: { id } }) => {
        settle("done");
        return id;
      },
      (error: unknown) => {
        const refusal = refusalOf(error);
        settle(refusal ? "refused" : "failed");
        if (refusal) this.refused(upload, refusal);
        throw error;
      },
    );
    upload.result.catch(() => {});
  }

  private refused(upload: Upload, refusal: ApiError | null): void {
    if (upload.refusal === refusal) return;
    upload.refusal = refusal;
    upload.told = upload.wanted;
    for (const listener of this.listeners) listener();
  }

  /**
   * Stops what may not go now: a file nobody has sent during a call, which
   * starts over after it, and everything once the session is over. One that
   * has wholly gone is let finish.
   */
  private makeWay(): void {
    const { status, huddle } = this.client.state;
    const over = isOver(status);
    if (!over && !huddle) return;
    for (const upload of this.going) {
      if (!over && (upload.wanted || upload.fraction === 1)) continue;
      const { stop } = upload;
      upload.state = "waiting";
      upload.stop = null;
      upload.fraction = 0;
      this.going.delete(upload);
      stop?.abort();
    }
  }

  /**
   * Deletes an upload, asking again until the server answers. It answers 404
   * for a file already gone, sent or scheduled, and a server from before it
   * could delete one does too: that one clears unsent files after a day.
   */
  private async remove(id: ID, wait = DELETE_AGAIN_MS): Promise<void> {
    if (isOver(this.client.state.status)) return;
    try {
      await this.client.api.call(endpoints.removeUpload, { params: { id } });
    } catch (error) {
      const answered = error instanceof ApiError && error.status < 500 && error.status !== 429;
      if (answered) return;
      setTimeout(() => void this.remove(id, Math.min(wait * 2, DELETE_AGAIN_MAX_MS)), wait);
    }
  }
}

/** Waits for `result` until `signal` stops it, which leaves the upload itself going. */
async function unlessStopped<T>(result: Promise<T>, signal: AbortSignal): Promise<T> {
  const stopped = new ApiError(0, "aborted");
  let stop = () => {};
  const asked = new Promise<never>((_, reject) => {
    stop = () => reject(stopped);
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) throw stopped;
    return await Promise.race([result, asked]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** This workspace's early uploads, begun with its first attached or scheduled file. */
export function earlyUploadsOf(client: WorkspaceClient): EarlyUploads {
  return (client.earlyUploads ??= new EarlyUploads(client));
}
