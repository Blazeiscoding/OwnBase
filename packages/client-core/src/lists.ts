import { endpoints } from "@ownbase/protocol";
import type {
  EditScheduledBody,
  FileKind,
  ID,
  Message,
  ReactionActivity,
  ScheduledMessage,
  SharedFile,
} from "@ownbase/protocol";
import type { StoreApi } from "zustand/vanilla";
import { answerOf, doneOf } from "./answers.js";
import type { Api, ApiError } from "./api.js";
import { timelineMessages } from "./messageCache.js";
import { PagedList } from "./pagedList.js";
import type { WorkspaceState } from "./workspaceState.js";

/** What Activity's tabs ask the server for. */
export type ActivityAsk = "unread" | "mentions" | "threads";

/** One entry of Activity's Reactions tab, known by its message and emoji. */
export type ReactionActivityRow = ReactionActivity & { id: string; channelId: ID };

/** A shared file, known by its own id as a paged list needs. */
export type SharedFileRow = SharedFile & { id: string };

export interface FileFilter {
  kind?: FileKind;
  userId?: ID;
  channelId?: ID;
  q?: string;
}

/** A followed thread's newest reply and how many replies are unread. */
export interface ThreadDetail {
  unreadCount: number;
  latestReply: Message | null;
}

type Store = StoreApi<WorkspaceState>;

/** Refreshes `list` each time `changed` says a change of the store may have made it out of date. */
function refreshWhen<T extends { id: string }>(
  store: Store,
  changed: (now: WorkspaceState, before: WorkspaceState, list: PagedList<T>) => boolean,
) {
  return (list: PagedList<T>) =>
    store.subscribe((now, before) => {
      if (changed(now, before, list)) list.refresh();
    });
}

/** A key of the store whose value changed for a conversation one of the listed rows is in. */
function changedFor(key: "changedContent" | "removedHistory") {
  return (
    now: WorkspaceState,
    before: WorkspaceState,
    list: { current: { items: readonly { channelId: ID }[] | null } },
  ) =>
    now[key] !== before[key] &&
    (list.current.items?.some((row) => now[key][row.channelId] !== before[key][row.channelId]) ??
      false);
}

/**
 * What a list shows, written out from the store, and the parts of the store
 * it is written from: while those are the same objects, so is what it says.
 */
interface Signature {
  reads: (s: WorkspaceState) => readonly unknown[];
  write: (s: WorkspaceState) => string;
}

/**
 * A change of what a list's signature says is a reason to read again. Most
 * changes of the store, typing or presence, touch none of what it reads, so
 * those are told apart by identity before anything is written out.
 */
function changedSignature({ reads, write }: Signature) {
  return (now: WorkspaceState, before: WorkspaceState) => {
    const was = reads(before);
    return !reads(now).every((part, i) => part === was[i]) && write(now) !== write(before);
  };
}

/** The pinned messages of a channel among those loaded here. */
const pinnedLoaded = (channelId: ID): Signature => ({
  reads: (s) => [s.timelines[channelId], s.messages],
  write: (s) =>
    timelineMessages(s, channelId)
      .filter((m) => m.pinned)
      .map((m) => m.id)
      .join(","),
});

const savedIds: Signature = {
  reads: (s) => [s.saved],
  write: (s) => Object.keys(s.saved).sort().join(","),
};

/** Following, unfollowing, reading and a new reply all change a followed thread's row. */
const followedThreads: Signature = {
  reads: (s) => [s.threadFollows],
  write: (s) =>
    Object.values(s.threadFollows)
      .filter((f) => f.following)
      .map((f) => `${f.rootId}:${f.lastReadSeq}:${f.lastSeq}`)
      .sort()
      .join(","),
};

/**
 * What arrived where Activity looks: in Unread, a new message in any
 * conversation joined or a new reply in a followed thread; in Threads, only
 * the reply.
 */
const activityArrivals = (ask: ActivityAsk): Signature => ({
  reads: (s) =>
    ask === "mentions"
      ? []
      : ask === "unread"
        ? [s.channelLastSeq, s.memberships, s.threadFollows]
        : [s.threadFollows],
  write: (s) =>
    ask === "mentions"
      ? ""
      : [
          ...(ask === "unread"
            ? Object.entries(s.channelLastSeq)
                .filter(([channelId]) => channelId in s.memberships)
                .map(([channelId, seq]) => `${channelId}:${seq}`)
            : []),
          ...Object.values(s.threadFollows).map((f) => `${f.rootId}:${f.lastSeq}`),
        ]
          .sort()
          .join(","),
});

/**
 * The lists beside the conversations: saved and pinned messages, followed
 * threads, shared files, Activity and the scheduled queue. Each reads itself
 * a page at a time while open and reads itself again when an event says what
 * it shows may have changed (UX-08), so whoever shows one only opens it.
 */
export class Lists {
  constructor(
    private readonly api: Api,
    private readonly store: Store,
  ) {}

  /** This account's saved messages, across every conversation it can read. */
  saved(): PagedList<Message> {
    return new PagedList<Message>(
      async (cursor, signal) => {
        const page = await this.api.call(
          endpoints.listSaved,
          { query: { limit: 30, cursor } },
          { signal },
        );
        return { items: page.messages, nextCursor: page.nextCursor };
      },
      {
        watch: refreshWhen(
          this.store,
          (now, before, list) =>
            changedSignature(savedIds)(now, before) ||
            changedFor("changedContent")(now, before, list),
        ),
      },
    );
  }

  /**
   * A channel's pinned messages. One older than the history loaded here is
   * not in that history, so its edit, deletion or unpinning by someone else
   * is heard through `changedContent` (Q08).
   */
  pins(channelId: ID): PagedList<Message> {
    const pinned = changedSignature(pinnedLoaded(channelId));
    return new PagedList<Message>(
      async (cursor, signal) => {
        const page = await this.api.call(
          endpoints.listPins,
          { params: { id: channelId }, query: { limit: 30, cursor } },
          { signal },
        );
        return { items: page.messages, nextCursor: page.nextCursor };
      },
      {
        watch: refreshWhen(
          this.store,
          (now, before, list) =>
            pinned(now, before) ||
            now.changedContent[channelId] !== before.changedContent[channelId] ||
            changedFor("changedContent")(now, before, list),
        ),
      },
    );
  }

  /** How many messages a channel has pinned and the newest of them, for its header. */
  pinSummary(channelId: ID, signal?: AbortSignal) {
    return answerOf(async () => {
      const page = await this.api.call(
        endpoints.listPins,
        { params: { id: channelId }, query: { limit: 1 } },
        { signal },
      );
      return { total: page.total, newest: page.messages[0] };
    });
  }

  /**
   * Threads this account follows, most recently active first, each as its
   * first message; `detail` has what the server said of each beside it.
   */
  followedThreads(unreadOnly: boolean): PagedList<Message> & {
    detail: (rootId: ID) => ThreadDetail | undefined;
  } {
    const details = new Map<ID, ThreadDetail>();
    const list = new PagedList<Message>(
      async (cursor, signal) => {
        const page = await this.api.listFollowedThreads({ cursor, unreadOnly }, signal);
        if (!signal.aborted)
          for (const t of page.threads)
            details.set(t.root.id, { unreadCount: t.unreadCount, latestReply: t.latestReply });
        return { items: page.threads.map((t) => t.root), nextCursor: page.nextCursor };
      },
      {
        watch: refreshWhen(
          this.store,
          (now, before, list) =>
            changedSignature(followedThreads)(now, before) ||
            changedFor("changedContent")(now, before, list),
        ),
      },
    );
    return Object.assign(list, { detail: (rootId: ID) => details.get(rootId) });
  }

  /** Files shared in the conversations this account can read (E7), newest first. */
  files(filter: FileFilter): PagedList<SharedFileRow> {
    return new PagedList<SharedFileRow>(
      async (cursor, signal) => {
        const page = await this.api.call(
          endpoints.listSharedFiles,
          { query: { limit: 30, ...filter, cursor } },
          { signal },
        );
        return {
          items: page.files.map((f) => ({ ...f, id: f.file.id })),
          nextCursor: page.nextCursor,
        };
      },
      { watch: refreshWhen<SharedFileRow>(this.store, changedFor("changedContent")) },
    );
  }

  /**
   * One of Activity's lists. The server refreshes the mention counts for
   * mention edits even when a count stays the same, so every change of them
   * is a reason to look again.
   */
  activity(ask: ActivityAsk): PagedList<Message> {
    const arrived = changedSignature(activityArrivals(ask));
    return new PagedList<Message>(
      async (cursor, signal) => {
        const page = await this.api.call(
          endpoints.activity,
          { query: { mode: ask, cursor } },
          { signal },
        );
        return { items: page.messages, nextCursor: page.nextCursor };
      },
      {
        watch: refreshWhen(
          this.store,
          (now, before, list) =>
            now.mentionCounts !== before.mentionCounts ||
            arrived(now, before) ||
            changedFor("changedContent")(now, before, list) ||
            changedFor("removedHistory")(now, before, list),
        ),
      },
    );
  }

  /**
   * Activity's Reactions tab (K13): others' reactions to this account's
   * messages, one entry per message and emoji, newest first. Each page also
   * says how far they have been seen, which the store takes.
   */
  reactionActivity(): PagedList<ReactionActivityRow> {
    return new PagedList<ReactionActivityRow>(
      async (cursor, signal) => {
        const page = await this.api.call(
          endpoints.reactionActivity,
          { query: { cursor } },
          { signal },
        );
        if (!cursor) {
          const { seenAt, unseen } = page;
          this.store.setState((s) =>
            seenAt < s.reactionActivity.seenAt
              ? {}
              : { reactionActivity: { ...s.reactionActivity, seenAt, unseen } },
          );
        }
        return {
          items: page.reactions.map((entry) => ({
            ...entry,
            id: `${entry.message.id}:${entry.emoji}`,
            channelId: entry.message.channelId,
          })),
          nextCursor: page.nextCursor,
        };
      },
      {
        watch: refreshWhen(
          this.store,
          (now, before, list) =>
            now.reactionActivity.revision !== before.reactionActivity.revision ||
            changedFor("changedContent")(now, before, list) ||
            changedFor("removedHistory")(now, before, list),
        ),
      },
    );
  }

  /** Messages queued to go out later, soonest first. */
  scheduled(): ScheduledList {
    return new ScheduledList(this.api, this.store);
  }
}

export interface ScheduledListState {
  /** Null until first read. */
  items: ScheduledMessage[] | null;
  loading: boolean;
  /** The last read failed; what was shown stays. */
  failed: boolean;
}

/**
 * The scheduled queue, read again whenever the server says it changed. A
 * change made here takes the place of any read in flight, and no read starts
 * until it is answered, so the list never shows the queue from before it.
 */
export class ScheduledList {
  private state: ScheduledListState = { items: null, loading: false, failed: false };
  private readonly listeners = new Set<(state: ScheduledListState) => void>();
  private request: AbortController | null = null;
  private changing = false;

  constructor(
    private readonly api: Api,
    private readonly store: Store,
  ) {}

  get current(): ScheduledListState {
    return this.state;
  }

  subscribe = (listener: (state: ScheduledListState) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads the queue and keeps it current until the function given back is called. */
  open(): () => void {
    void this.reload();
    const unwatch = this.store.subscribe((now, before) => {
      if (now.scheduledChanges !== before.scheduledChanges) void this.reload();
    });
    return () => {
      unwatch();
      this.request?.abort();
      this.request = null;
    };
  }

  async reload(): Promise<void> {
    if (this.changing) return;
    this.request?.abort();
    const controller = new AbortController();
    this.request = controller;
    this.set({ loading: true, failed: false });
    try {
      const { scheduled } = await this.api.call(
        endpoints.listScheduled,
        {},
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) this.set({ items: scheduled });
    } catch {
      if (!controller.signal.aborted) this.set({ failed: true });
    } finally {
      if (this.request === controller) {
        this.request = null;
        this.set({ loading: false });
      }
    }
  }

  /** Calls one back. A refusal leaves the list unchanged. */
  cancel(id: ID): Promise<ApiError | null> {
    return this.change(async () => {
      await this.api.call(endpoints.cancelScheduled, { params: { id } });
      return this.state.items?.filter((item) => item.id !== id) ?? null;
    });
  }

  /** Requeues one for `sendAt`; a past time sends it on the next flush. */
  reschedule(id: ID, sendAt: number): Promise<ApiError | null> {
    return this.change(async () => {
      const { scheduled } = await this.api.call(endpoints.rescheduleMessage, {
        params: { id },
        body: { sendAt },
      });
      return (
        this.state.items
          ?.map((item) => (item.id === id ? scheduled : item))
          .sort((a, b) => a.sendAt - b.sendAt) ?? null
      );
    });
  }

  /** Makes a repeating one send once more, at its time, and then no more. */
  stopRepeating(id: ID): Promise<ApiError | null> {
    return this.change(async () => {
      const { scheduled } = await this.api.call(endpoints.stopRepeating, { params: { id } });
      return this.state.items?.map((item) => (item.id === id ? scheduled : item)) ?? null;
    });
  }

  /** With `expectedText`, refused as `scheduled_changed` if the words are no longer those. */
  edit(id: ID, body: EditScheduledBody): Promise<ApiError | null> {
    return this.change(async () => {
      const { scheduled } = await this.api.call(endpoints.editScheduledMessage, {
        params: { id },
        body,
      });
      return this.state.items?.map((item) => (item.id === id ? scheduled : item)) ?? null;
    });
  }

  private async change(make: () => Promise<ScheduledMessage[] | null>): Promise<ApiError | null> {
    if (this.changing) return null;
    this.changing = true;
    this.request?.abort();
    this.request = null;
    this.set({ loading: false });
    const refused = await doneOf(async () => this.set({ items: await make() }));
    this.changing = false;
    return refused;
  }

  private set(patch: Partial<ScheduledListState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener(this.state);
  }
}
