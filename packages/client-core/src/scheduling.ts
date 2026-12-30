import type { ID, RepeatRule, ScheduleMessageBody, ScheduledMessage } from "@ownbase/protocol";
import {
  readWorkspaceStorage,
  workspaceStorageKey,
  writeWorkspaceStorage,
  type StorageHost,
  type WorkspaceStorageKey,
} from "./deviceStorage.js";
import { draftKey } from "./drafts.js";
import type { ScheduleRequests } from "./scheduleRequests.js";
import type { WorkspaceClient } from "./workspace.js";

/** Where a message is scheduled to: a channel, or a thread in it. */
export interface SchedulePlace {
  channelId: ID;
  threadRootId?: ID;
}

/** A message to schedule, as its author wrote it. */
export interface ScheduleDraft {
  text: string;
  files: File[];
  sendAt: number;
  /** A reply that is also to be shown in the channel. */
  alsoToChannel?: boolean;
  /** Sends it again after each send (K14). */
  repeat?: RepeatRule;
}

/**
 * What scheduling came to. A failure says why, as a sentence to show, and
 * `saved` is the request kept on this device when it may have reached the
 * server: `check` asks again with it, and cannot schedule it twice.
 */
export type ScheduleAnswer =
  | { ok: true; scheduled: ScheduledMessage; request: ScheduleMessageBody }
  | { ok: false; reason: string; saved: ScheduleMessageBody | null };

/** The request a composer kept from before, or why it could not be read. */
export type SavedSchedule = { request: ScheduleMessageBody | null } | { failed: string };

const NOT_LOADED = "Send later could not load. Check your connection and try again.";

/**
 * Schedules messages for later (E3), keeping each request on this device
 * before it goes: a request whose answer was lost, even by a restart, is
 * asked again with the same nonce rather than scheduled twice. One composer's
 * request at a time, under its draft key.
 */
export class ScheduledSends {
  private asking: Promise<ScheduleRequests> | null = null;

  constructor(
    private readonly client: WorkspaceClient,
    private readonly host: StorageHost,
  ) {}

  /** The request kept for this place from before, waiting to be checked. */
  async saved(place: SchedulePlace): Promise<SavedSchedule> {
    const key = this.keyOf(place);
    if (!key) return { request: null };
    let value: unknown;
    try {
      value = await readWorkspaceStorage<unknown>(this.host, key);
    } catch {
      return {
        failed:
          "Could not load a message you were scheduling. Press Try again before you send this draft.",
      };
    }
    if (value == null) return { request: null };
    // The request schemas bring their validation library with them, which is
    // most of a tenth of the app. A saved request is rare, so they load only
    // when there is one to check.
    const parsed = (await import("@ownbase/protocol/rest")).scheduleMessageBody.safeParse(value);
    if (
      !parsed.success ||
      !parsed.data.nonce ||
      (parsed.data.threadRootId ?? null) !== (place.threadRootId ?? null)
    )
      return {
        failed:
          "Could not read a message you were scheduling. Your draft is still here. Look in Scheduled before you send it again.",
      };
    return { request: parsed.data };
  }

  /**
   * Fetches the part that asks the server, which most visits never need. Send
   * later fetches it as it opens, so choosing a time does not wait for it.
   */
  load(): Promise<ScheduleRequests> {
    return (this.asking ??= import("./scheduleRequests.js").then(
      (m) =>
        new m.ScheduleRequests(
          this.client,
          this.host,
          (place) => this.keyOf(place),
          (place) => this.forget(place),
        ),
      (error: unknown) => {
        this.asking = null;
        throw error;
      },
    ));
  }

  /**
   * Uploads the files, keeps the request on this device, then schedules it.
   * `signal` stops the uploads.
   */
  schedule(
    place: SchedulePlace,
    draft: ScheduleDraft,
    signal?: AbortSignal,
  ): Promise<ScheduleAnswer> {
    return this.load().then(
      (requests) => requests.schedule(place, draft, signal),
      () => ({ ok: false, reason: `${NOT_LOADED} Your draft is still here.`, saved: null }),
    );
  }

  /** Asks again with a request kept from before, which cannot schedule it twice. */
  check(place: SchedulePlace, request: ScheduleMessageBody): Promise<ScheduleAnswer> {
    return this.load().then(
      (requests) => requests.check(place, request),
      () => ({
        ok: false,
        reason: `${NOT_LOADED} Your message is still saved here.`,
        saved: request,
      }),
    );
  }

  /** Schedules a repeating message typed as a command (/remind). */
  async repeat(...args: Parameters<ScheduleRequests["repeat"]>) {
    return (await this.load()).repeat(...args);
  }

  /** Stops keeping this place's request; false when the device could not let it go. */
  async forget(place: SchedulePlace): Promise<boolean> {
    const key = this.keyOf(place);
    if (!key) return false;
    try {
      await writeWorkspaceStorage(this.host, key, null);
      return true;
    } catch {
      return false;
    }
  }

  private keyOf(place: SchedulePlace): WorkspaceStorageKey | null {
    const { workspaceId, self } = this.client.state;
    return workspaceStorageKey(
      this.client.baseUrl,
      workspaceId,
      self?.id,
      "schedule-request",
      draftKey(place.channelId, place.threadRootId),
    );
  }
}
