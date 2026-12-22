import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { isRoom, type FileMeta, type ID } from "@ownbase/protocol";
import { timelineMessages } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { formatDay, sameDay } from "../lib/format.js";
import { MessageItem } from "./MessageItem.js";
import { DeletedEditNote, placeDeletedEdits, useDeletedEdits } from "./DeletedEdit.js";
import { ReplyQuote } from "./ReplyQuote.js";
import { ForwardSlot } from "./ForwardSlot.js";
import { PendingPoll } from "./Polls.js";
import { Avatar } from "./Avatar.js";
import { ListStatus } from "./ListStatus.js";
import { Lightbox, PendingAttachments } from "./Attachments.js";
import { GifSlot, messageParts } from "./GifSlot.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import { Swap } from "./Motion.js";
import { PendingStatus } from "./PendingStatus.js";
import { usePendingNonces, usePendingSend } from "../lib/pendingSends.js";
import { useRovingMessages } from "../lib/useRovingMessages.js";
import {
  rememberReadingPosition,
  rememberedReadingPosition,
  type ReadingPosition,
} from "../lib/route.js";
import { useToday } from "../lib/today.js";
import { noteUnreadFrom } from "../lib/ai.js";
import { NavigationContext } from "../lib/navigation.js";

// A slash command's private answers, fetched as the workspace opens with the
// other parts only some messages carry.
const LazyEphemeralRow = lazy(() =>
  messageParts.load().then((module) => ({ default: module.EphemeralRow })),
);
const LazyDroppedEphemerals = lazy(() =>
  messageParts.load().then((module) => ({ default: module.DroppedEphemeralsNotice })),
);

const GROUP_WINDOW_MS = 5 * 60 * 1000;

interface Anchor {
  id: string;
  /** Distance from the top of the viewport to the top of that row. */
  offset: number;
}

/** The first row reaching into the viewport, and where it currently sits. */
function topAnchor(el: HTMLElement): Anchor | null {
  for (const row of el.querySelectorAll<HTMLElement>("[data-mid]")) {
    if (row.offsetTop + row.offsetHeight > el.scrollTop) {
      return { id: row.dataset.mid!, offset: row.offsetTop - el.scrollTop };
    }
  }
  return null;
}

/** Puts that row back where it was, whatever changed around it. */
function restoreAnchor(el: HTMLElement, anchor: Anchor | null): void {
  if (!anchor) return;
  const row = el.querySelector<HTMLElement>(`[data-mid="${CSS.escape(anchor.id)}"]`);
  if (row) el.scrollTop = row.offsetTop - anchor.offset;
}

/** The red New line above the first unread message. */
const NEW_LINE = '[role="separator"][aria-label="New messages"]';

interface Props {
  channelId: ID;
  readActive?: boolean;
  /** When set, scroll to this message and flash it. */
  highlightMessageId?: ID | null;
  onOpenThread: (rootId: ID) => void;
  onChannelClick: (id: ID) => void;
  onOpenProfile: (userId: ID) => void;
  /** First steps an empty channel offers: bringing people in, describing it. */
  onInvite?: () => void;
  onDetails?: () => void;
}

export const MessageTimeline = memo(function MessageTimeline({
  channelId,
  readActive = true,
  highlightMessageId,
  onOpenThread,
  onChannelClick,
  onOpenProfile,
  onInvite,
  onDetails,
}: Props) {
  const client = useClient();
  const timeline = useWorkspace((s) => s.timelines[channelId]);
  const ephemerals = useWorkspace((s) => s.ephemerals[channelId]);
  const droppedEphemerals = useWorkspace((s) => s.ephemeralsDropped[channelId] ?? 0);
  const parts = messageParts.loaded();
  const EphemeralRow = parts?.EphemeralRow ?? LazyEphemeralRow;
  const DroppedEphemeralsNotice = parts?.DroppedEphemeralsNotice ?? LazyDroppedEphemerals;
  const selfId = useWorkspace((s) => s.self?.id);
  const readBoundary = useRef({ channelId, seq: client.state.memberships[channelId] ?? 0 });
  if (readBoundary.current.channelId !== channelId)
    readBoundary.current = { channelId, seq: client.state.memberships[channelId] ?? 0 };
  // Marked unread from a message here: the New line moves up to it at once.
  const readCursor = useWorkspace((s) => s.memberships[channelId] ?? 0);
  if (readCursor < readBoundary.current.seq) readBoundary.current.seq = readCursor;
  const scroller = useRef<HTMLDivElement>(null);
  const pinnedToBottom = useRef(true);
  /**
   * Scrolled up from the newest, and how many have come in since, which the
   * pill at the bottom offers to go down to (Slack's "New messages").
   */
  const [away, setAway] = useState<{ newer: number } | null>(null);
  /** The New line is above what is on screen, so the pill at the top offers it. */
  const [unreadAbove, setUnreadAbove] = useState(false);
  /** The conversation whose first load has finished, and whose opening place is settled. */
  const initialLoaded = useRef<ID | null>(null);
  const placedUnread = useRef<ID | null>(null);
  /** The opening load this view is waiting for, until another conversation opens. */
  const opening = useRef<object | null>(null);
  /** The top message as older ones load above it, put back after each render. */
  const historyAnchor = useRef<Anchor | null>(null);
  // Going to the newest is shown by its own pill, not by the list.
  const status = useWorkspace((s) => s.timelineStatus[channelId]);
  const loadingHistory = status?.loading === "latest" ? null : (status?.loading ?? null);
  const historyError = status?.error === "latest" ? null : (status?.error ?? null);
  const [lightbox, setLightbox] = useState<{
    file: FileMeta;
    gallery?: FileMeta[];
    from?: { userId: ID; at: number };
  } | null>(null);
  const openImage = useCallback(
    (file: FileMeta, gallery?: FileMeta[]) => {
      // Who shared it: the message here that holds it. A forwarded or linked
      // card's picture belongs to a message elsewhere, and goes without.
      const holder = timelineMessages(client.state, channelId).find((m) =>
        m.files?.some((f) => f.id === file.id),
      );
      setLightbox({
        file,
        gallery,
        ...(holder ? { from: { userId: holder.userId, at: holder.createdAt } } : {}),
      });
    },
    [client, channelId],
  );
  const highlightRef = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  /** Suppresses paging while a jump's programmatic scroll settles. */
  const settlingJump = useRef(false);
  /**
   * Where Back, Forward or a reload says this conversation was being read,
   * waiting for its message to render before the view goes back there.
   */
  const pendingPosition = useRef<ReadingPosition | null>(null);
  /**
   * Renders again, so a position just read is put back once its message is
   * on screen. Setting the ref renders nothing, and the history request's
   * own state can end where it began within one render: a conversation held
   * here answers before React renders, and that render then commits nothing.
   * The first load ending needs it too, for the view to go to the New line.
   */
  const [, lookForPosition] = useReducer((renders: number) => renders + 1, 0);
  /** Where this conversation is being read now, noted as the reader scrolls. */
  const reading = useRef<{ channelId: ID; position: ReadingPosition | null } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteReading = useCallback(
    (flush: boolean) => {
      if (noteTimer.current !== null) clearTimeout(noteTimer.current);
      noteTimer.current = null;
      const write = () => {
        noteTimer.current = null;
        const now = reading.current;
        if (now) rememberReadingPosition(client.baseUrl, now.channelId, now.position);
      };
      if (flush) write();
      else noteTimer.current = setTimeout(write, 200);
    },
    [client],
  );

  const requestHistory = useCallback(
    (kind: "initial" | "older" | "newer") => {
      const loading = client.state.timelineStatus[channelId]?.loading;
      if (kind !== "initial" && loading && loading !== "latest") return;
      const container = scroller.current;
      const anchor = kind === "older" && container ? topAnchor(container) : null;
      if (kind === "newer") {
        void client.history.loadNewer(channelId);
        return;
      }
      const ticket = {};
      if (kind === "initial") opening.current = ticket;
      const load = client.history.loadTimeline(channelId, {
        older: kind === "older",
        // More missed than one page holds opens at the first of them, not the newest.
        unreadAfter:
          kind === "initial" && !pendingPosition.current ? readBoundary.current.seq : undefined,
      });
      if (anchor && client.state.timelineStatus[channelId]?.loading === "older")
        historyAnchor.current = anchor;
      if (kind === "initial")
        void load.then(() => {
          if (opening.current === ticket && client.state.timelines[channelId]?.loaded) {
            initialLoaded.current = channelId;
            // The rows have drawn already, so the New line is placed by this render.
            lookForPosition();
          }
        });
    },
    [client, channelId],
  );

  useEffect(() => {
    historyAnchor.current = null;
    setAway(null);
    setUnreadAbove(false);
    // A jump anchors the view. Arriving by Back, Forward or a reload returns
    // to where the conversation was being read; anything else tails the newest.
    if (!highlightMessageId) {
      const position = rememberedReadingPosition(client.baseUrl, channelId);
      pendingPosition.current = position;
      pinnedToBottom.current = position === null;
      if (position) lookForPosition();
      requestHistory("initial");
    } else {
      pendingPosition.current = null;
    }
    return () => {
      opening.current = null;
    };
  }, [client, channelId, highlightMessageId, requestHistory]);

  const items = useWorkspace((s) => timelineMessages(s, channelId));
  const newestId = items.at(-1)?.id;
  const deletedEdits = placeDeletedEdits(useDeletedEdits(channelId, items), items);
  // Where the New line goes is known only with something already read loaded
  // above it, or nothing older at all: otherwise the first unread may be
  // further up, and a line above the oldest loaded would say it was here.
  const lineKnown = !timeline?.hasMore || (items[0]?.seq ?? 0) <= readBoundary.current.seq;
  const firstUnread = lineKnown
    ? items.findIndex(
        (message) => message.seq > readBoundary.current.seq && message.userId !== selfId,
      )
    : -1;
  // By nonce, so an upload's progress redraws its own row and not the timeline (O20).
  const channelPending = usePendingNonces(channelId, null);
  // Where the unread began as the conversation opened, for Summarise unread (K30).
  const unreadSince = items.some(
    (message) => message.seq > readBoundary.current.seq && message.userId !== selfId,
  )
    ? readBoundary.current.seq
    : null;
  useEffect(() => {
    noteUnreadFrom(channelId, unreadSince);
    return () => noteUnreadFrom(channelId, null);
  }, [channelId, unreadSince]);
  const summaries = useWorkspace((s) => s.ai?.summaries === true);
  const nav = useContext(NavigationContext);

  // A message that comes in while the reader is at the newest rises into
  // place, and one of yours, already shown faded as it went, brightens. Not a
  // page of history, another conversation, or a crowd caught up at once.
  const arrived = useRef(new Set<ID>());
  const tail = useRef<{ channelId: ID; newest?: ID; live: boolean } | null>(null);
  const last = tail.current;
  if (last?.channelId !== channelId) arrived.current.clear();
  else if (last.live && last.newest) {
    const fresh = items.filter((message) => message.id > last.newest!);
    if (fresh.length <= 3) for (const message of fresh) arrived.current.add(message.id);
  }
  useLayoutEffect(() => {
    tail.current = {
      channelId,
      newest: items.at(-1)?.id,
      live: !!timeline?.loaded && !timeline.hasMoreNewer,
    };
  });

  // Sending brings you down to what you sent, as Discord and Slack do: a reply
  // to something far up would otherwise land out of sight, and stay unread.
  const sends = useRef(channelPending.length);
  useLayoutEffect(() => {
    if (channelPending.length > sends.current) pinnedToBottom.current = true;
    sends.current = channelPending.length;
  }, [channelPending.length]);

  // Keep the view pinned to the newest message unless the user scrolled up.
  // An anchored view must never be yanked to the bottom: that both loses the
  // jumped-to message and reads as a scroll-to-bottom, which pages forward.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !pinnedToBottom.current) return;
    if (highlightMessageId || timeline?.hasMoreNewer) return;
    el.scrollTop = el.scrollHeight;
  }, [
    items.length,
    newestId,
    channelPending.length,
    channelId,
    highlightMessageId,
    timeline?.hasMoreNewer,
  ]);

  // A new message is not the only thing that moves the bottom out of view.
  // Opening a side panel or resizing the window changes the scroller's size,
  // and messages rewrapping to the new width, or a reaction added to the last
  // one, change the size of what it holds. Neither runs the effect above, so a
  // reader at the bottom would find the newest message under the composer.
  const content = useRef<HTMLDivElement>(null);
  const roving = useRovingMessages(content);
  // Another conversation fades in rather than snapping, as Discord's does;
  // not for anyone who asked for less motion.
  const shownChannel = useRef(channelId);
  useEffect(() => {
    if (shownChannel.current === channelId) return;
    shownChannel.current = channelId;
    const el = content.current;
    if (!el || typeof el.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  }, [channelId]);
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!pinnedToBottom.current || highlightMessageId || timeline?.hasMoreNewer) return;
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [highlightMessageId, timeline?.hasMoreNewer]);

  // Opening a conversation with more unread than fits starts at the New line,
  // as Slack does, rather than at the newest with the first unread far above.
  // Once, after its first load; not after a jump or a remembered place.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- waits for the first load, known only from refs, so it runs after every render; placedUnread makes it act once per conversation
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || placedUnread.current === channelId || initialLoaded.current !== channelId) return;
    placedUnread.current = channelId;
    // A window opened at the first unread is not the newest, and is placed too.
    if (highlightMessageId || pendingPosition.current) return;
    // Never read here, as someone who has just joined: all of it is "new",
    // and the place to start is the newest, not the top of its history.
    if (readBoundary.current.seq === 0) return;
    const line = el.querySelector<HTMLElement>(NEW_LINE);
    if (!line) return;
    const box = el.getBoundingClientRect();
    const at = line.getBoundingClientRect();
    // Above the newest, or below the top of a window opened on what was missed.
    if (at.top >= box.top && at.bottom <= box.bottom) return;
    el.scrollTop += at.top - box.top - 12;
    pinnedToBottom.current = false;
    lastScrollTop.current = el.scrollTop;
    setAway({ newer: 0 });
  });

  // Messages that come in while the reader is scrolled up are counted for the pill.
  const newestSeen = useRef<{ channelId: ID; id?: ID } | null>(null);
  useEffect(() => {
    const newest = newestId;
    const before = newestSeen.current;
    newestSeen.current = { channelId, id: newest };
    if (!before || before.channelId !== channelId || !before.id || !newest) return;
    if (pinnedToBottom.current || timeline?.hasMoreNewer) return;
    const since = before.id;
    const fresh = items.filter((m) => m.id > since && m.userId !== selfId).length;
    if (fresh > 0) setAway((was) => ({ newer: (was?.newer ?? 0) + fresh }));
  }, [channelId, newestId, items, selfId, timeline?.hasMoreNewer]);

  /** The conversation whose New line has been on screen; its pill is not offered again. */
  const lineSeen = useRef<ID | null>(null);
  const checkUnreadAbove = useCallback(
    (el: HTMLElement) => {
      const line = el.querySelector<HTMLElement>(NEW_LINE);
      const box = el.getBoundingClientRect();
      const at = line?.getBoundingClientRect();
      if (at && at.bottom >= box.top + 4 && at.top <= box.bottom) lineSeen.current = channelId;
      const above = !!at && at.bottom < box.top + 4 && lineSeen.current !== channelId;
      setUnreadAbove((was) => (was === above ? was : above));
    },
    [channelId],
  );
  useEffect(() => {
    if (scroller.current) checkUnreadAbove(scroller.current);
  }, [channelId, firstUnread, items.length, checkUnreadAbove]);

  const smooth = (): ScrollBehavior =>
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  function toNewest() {
    const el = scroller.current;
    if (!el) return;
    pinnedToBottom.current = true;
    setAway(null);
    el.scrollTo({ top: el.scrollHeight, behavior: smooth() });
  }
  function toFirstUnread() {
    const el = scroller.current;
    const line = el?.querySelector<HTMLElement>(NEW_LINE);
    if (!el || !line) return;
    const offset = line.getBoundingClientRect().top - el.getBoundingClientRect().top;
    el.scrollTo({ top: el.scrollTop + offset - 12, behavior: smooth() });
  }

  // Live messages arriving in a long-running channel eventually trim the oldest
  // ones off the top. That removes content above the viewport, which would
  // slide everything up by exactly the height that vanished. Give it back.
  const lastFirstId = useRef<ID | null>(null);
  const lastChannel = useRef<ID | null>(null);
  const lastScrollHeight = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const firstId = items[0]?.id ?? null;
    // Message ids sort lexicographically, so a *later* first id means the top
    // was trimmed, while an earlier one means older messages were prepended.
    // Comparing across a channel switch would be meaningless.
    const trimmedTop =
      lastChannel.current === channelId &&
      lastFirstId.current !== null &&
      firstId !== null &&
      firstId > lastFirstId.current;
    if (trimmedTop && !pinnedToBottom.current && loadingHistory !== "older") {
      el.scrollTop -= lastScrollHeight.current - el.scrollHeight;
    }
    lastFirstId.current = firstId;
    lastChannel.current = channelId;
    lastScrollHeight.current = el.scrollHeight;
  });

  // Restore after React commits both the rows and the loading indicator. Doing
  // this before removing the indicator shifts the reader by its height.
  useLayoutEffect(() => {
    const saved = historyAnchor.current;
    if (saved && scroller.current) restoreAnchor(scroller.current, saved);
    if (loadingHistory === null) historyAnchor.current = null;
  });

  // Bring the jumped-to message into view once it has rendered. After the
  // effects above, which move the scroller for rows trimmed or loaded.
  useLayoutEffect(() => {
    if (!highlightMessageId) return;
    pinnedToBottom.current = false;
    settlingJump.current = true;
    highlightRef.current?.scrollIntoView({ block: "center" });
    // The browser sends the scroll events this causes a frame or more later,
    // and none says they are over; until then they are not the reader's.
    const settle = setTimeout(() => {
      settlingJump.current = false;
      lastScrollTop.current = scroller.current?.scrollTop ?? 0;
    }, 500);
    return () => clearTimeout(settle);
  }, [highlightMessageId, items.length]);

  // The scroller is reused across channels, so its position carries over.
  useEffect(() => {
    lastScrollTop.current = scroller.current?.scrollTop ?? 0;
  }, [channelId]);

  // Put the reader back where this entry says, once that message is on
  // screen. If the conversation has loaded without it, read from the newest.
  useLayoutEffect(() => {
    const position = pendingPosition.current;
    const el = scroller.current;
    if (!position || !el) return;
    if (el.querySelector(`[data-mid="${CSS.escape(position.messageId)}"]`)) {
      pendingPosition.current = null;
      restoreAnchor(el, { id: position.messageId, offset: position.offset });
      pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      lastScrollTop.current = el.scrollTop;
      return;
    }
    if (timeline?.loaded && loadingHistory === null) {
      pendingPosition.current = null;
      pinnedToBottom.current = true;
      el.scrollTop = el.scrollHeight;
    }
  });

  // What was noted last is written before leaving the conversation, or the page.
  useEffect(() => {
    const flush = () => noteReading(true);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [client, channelId, noteReading]);

  const readVisibleTail = useCallback(() => {
    if (
      !readActive ||
      !pinnedToBottom.current ||
      !document.hasFocus() ||
      document.visibilityState !== "visible"
    )
      return;
    client.readMarks.readLoadedTail(channelId);
  }, [readActive, client, channelId]);

  // Do not acknowledge a newer socket watermark until its history is on screen.
  useEffect(() => {
    readVisibleTail();
    window.addEventListener("focus", readVisibleTail);
    document.addEventListener("visibilitychange", readVisibleTail);
    return () => {
      window.removeEventListener("focus", readVisibleTail);
      document.removeEventListener("visibilitychange", readVisibleTail);
    };
  }, [
    client,
    channelId,
    items.length,
    newestId,
    timeline?.hasMoreNewer,
    timeline?.loaded,
    timeline?.readThroughSeq,
    readActive,
    readVisibleTail,
  ]);

  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    pinnedToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    readVisibleTail();
    // A screen or more up, the pill offers the way back down; at the bottom it goes.
    const farUp = el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight;
    if (pinnedToBottom.current) setAway((was) => (was ? null : was));
    else if (farUp) setAway((was) => was ?? { newer: 0 });
    checkUnreadAbove(el);
    // Not while a position waits to be put back: that would overwrite it.
    if (!pendingPosition.current) {
      const anchor = pinnedToBottom.current ? null : topAnchor(el);
      reading.current = {
        channelId,
        position: anchor ? { messageId: anchor.id, offset: anchor.offset } : null,
      };
      noteReading(false);
    }

    // Page forward only when the user actively scrolls down to the bottom of
    // an anchored view — otherwise a window shorter than the viewport would
    // cascade through every page back to the tail on its own.
    const scrolledDown = el.scrollTop > lastScrollTop.current + 1;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    lastScrollTop.current = el.scrollTop;
    if (
      scrolledDown &&
      atBottom &&
      !settlingJump.current &&
      timeline?.hasMoreNewer &&
      !historyError
    ) {
      requestHistory("newer");
    }

    if (el.scrollTop < 400 && timeline?.hasMore && !historyError) {
      requestHistory("older");
    }
  }

  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      // A region, so its name is heard; not a log, which MessageAnnouncer is,
      // or every message loaded with history would be read out.
      role="region"
      aria-label="Message history"
      className="timeline-scroll flex min-h-0 flex-1 flex-col overflow-y-auto pb-3"
      aria-busy={loadingHistory !== null}
    >
      {unreadAbove && firstUnread >= 0 && (
        <div className="pointer-events-none sticky top-0 z-10 h-0 shrink-0">
          <div className="absolute left-1/2 top-2 flex -translate-x-1/2 gap-1.5">
            <button
              type="button"
              onClick={toFirstUnread}
              className="timeline-pill pointer-events-auto"
            >
              <Icon name="arrow" size={13} style={{ transform: "rotate(-90deg)" }} />
              {/* Newer ones not loaded yet would go uncounted. */}
              {timeline?.hasMoreNewer
                ? "New messages"
                : items.length - firstUnread === 1
                  ? "1 new message"
                  : `${items.length - firstUnread} new messages`}
            </button>
            {summaries && unreadSince !== null && nav && (
              <button
                type="button"
                onClick={() =>
                  nav.navigate({
                    to: "panel",
                    panel: { kind: "summary", channelId, afterSeq: unreadSince, asked: Date.now() },
                  })
                }
                className="timeline-pill pointer-events-auto"
              >
                <Icon name="sparkles" size={13} />
                Summarise unread
              </button>
            )}
          </div>
        </div>
      )}
      {/* A short conversation sits on the composer, as in any chat, rather than
          at the top with an empty page between it and where you write. */}
      <div
        role="presentation"
        ref={content}
        onFocus={roving.onFocus}
        onKeyDown={roving.onKeyDown}
        className="mt-auto shrink-0"
      >
        <ListStatus
          className="px-4"
          // A cached conversation refreshing on open says nothing; paging
          // through history, or a conversation not seen yet, does.
          loading={
            (loadingHistory !== null && loadingHistory !== "initial") ||
            (!timeline?.loaded && !historyError)
          }
          placeholder={!timeline?.loaded}
          loadingLabel={
            timeline?.loaded ? `Loading ${loadingHistory} messages…` : "Loading conversation…"
          }
          error={
            historyError
              ? `Could not load ${historyError === "initial" ? "this conversation" : `${historyError} messages`}.`
              : null
          }
          onRetry={() => {
            if (historyError) requestHistory(historyError);
          }}
        />
        {timeline?.hasMore && (
          <button
            className="mx-auto my-2 block rounded-full border border-edge px-3 py-1 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink disabled:opacity-40"
            disabled={loadingHistory !== null}
            onClick={() => requestHistory("older")}
          >
            Load older messages
          </button>
        )}
        {!timeline?.hasMore && timeline?.loaded && (
          <ChannelIntro
            channelId={channelId}
            empty={items.length === 0}
            onInvite={onInvite}
            onDetails={onDetails}
            onOpenProfile={onOpenProfile}
          />
        )}
        {items.map((msg, i) => {
          const prev = items[i - 1];
          const newDay = !prev || !sameDay(prev.createdAt, msg.createdAt);
          const compact =
            !newDay &&
            !!prev &&
            prev.userId === msg.userId &&
            msg.createdAt - prev.createdAt < GROUP_WINDOW_MS &&
            prev.replyCount === 0 &&
            // A reply shows what it answers above its author, as Discord does.
            !msg.replyTo;
          return (
            <div
              key={msg.id}
              data-mid={msg.id}
              ref={msg.id === highlightMessageId ? highlightRef : undefined}
              className={
                arrived.current.has(msg.id)
                  ? msg.userId === selfId
                    ? "animate-sent"
                    : "animate-message-in"
                  : undefined
              }
            >
              {deletedEdits[i]!.map((gone) => (
                <DeletedEditNote key={gone.id} channelId={channelId} messageId={gone.id} />
              ))}
              {newDay && <DayDivider ts={msg.createdAt} />}
              {i === firstUnread && (
                <div
                  role="separator"
                  aria-label="New messages"
                  className="relative my-2 flex items-center gap-1 pl-4 pr-3.5"
                >
                  {/* Discord's red rule, with its tag at the end of the line. */}
                  <span className="h-px flex-1 bg-[var(--mention-red)]" />
                  <span className="badge-mention rounded-md px-1.5 text-[11px] font-semibold leading-4">
                    New
                  </span>
                </div>
              )}
              <MessageItem
                message={msg}
                compact={compact}
                onOpenThread={onOpenThread}
                onChannelClick={onChannelClick}
                onOpenImage={openImage}
                onOpenProfile={onOpenProfile}
                highlighted={msg.id === highlightMessageId}
              />
            </div>
          );
        })}
        {deletedEdits[items.length]!.map((gone) => (
          <DeletedEditNote key={gone.id} channelId={channelId} messageId={gone.id} />
        ))}
        {timeline?.hasMoreNewer && (
          <button
            className="mx-auto my-2 block rounded-full border border-edge px-3 py-1 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink disabled:opacity-40"
            disabled={loadingHistory !== null}
            onClick={() => requestHistory("newer")}
          >
            Load newer messages
          </button>
        )}
        {channelPending.map((nonce) => (
          <PendingRow key={nonce} nonce={nonce} />
        ))}
        <Suspense fallback={null}>
          {droppedEphemerals > 0 && (
            <DroppedEphemeralsNotice channelId={channelId} count={droppedEphemerals} />
          )}
          {(ephemerals ?? []).map((e) => (
            <EphemeralRow key={e.id} message={e} channelId={channelId} />
          ))}
        </Suspense>
        <TypingLine channelId={channelId} />
      </div>
      {away && !timeline?.hasMoreNewer && (
        <div className="pointer-events-none sticky bottom-0 z-10 h-0 shrink-0">
          <button
            type="button"
            onClick={toNewest}
            className="timeline-pill pointer-events-auto absolute bottom-3 left-1/2 -translate-x-1/2"
          >
            <Icon name="arrow" size={13} style={{ transform: "rotate(90deg)" }} />
            {away.newer === 0
              ? "Jump to latest"
              : away.newer === 1
                ? "1 new message"
                : `${away.newer} new messages`}
          </button>
        </div>
      )}
      {lightbox && (
        <Lightbox
          file={lightbox.file}
          gallery={lightbox.gallery}
          from={lightbox.from}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
});

/** Shown while the view is parked mid-history after a jump. */
export function JumpToLatestBar({ channelId, onJump }: { channelId: ID; onJump?: () => void }) {
  const client = useClient();
  const anchored = useWorkspace((s) => s.timelines[channelId]?.hasMoreNewer ?? false);
  // Opened at what was missed, rather than jumped back to something read.
  const catchingUp = useWorkspace((s) => {
    const read = s.memberships[channelId] ?? 0;
    return read > 0 && timelineMessages(s, channelId).some((m) => m.seq > read);
  });
  const busy = useWorkspace((s) => s.timelineStatus[channelId]?.loading === "latest");
  const error = useWorkspace((s) => s.timelineStatus[channelId]?.error === "latest");
  function jump() {
    if (busy) return;
    onJump?.();
    void client.history.jumpToLatest(channelId);
  }
  if (!anchored) return null;
  return (
    <div className="flex flex-col items-center gap-1 px-5 pb-1">
      {error && (
        <p role="alert" className="text-xs text-ink-dim">
          Could not load the latest messages. The ones you were reading are still here.
        </p>
      )}
      <button
        disabled={busy}
        onClick={jump}
        className="rounded-full border border-copper/50 bg-copper/15 px-3 py-1 text-[12px] font-medium text-copper transition-colors hover:bg-copper/25"
      >
        {busy ? (
          "Loading latest messages…"
        ) : (
          <>
            {error
              ? "Retry jump to latest"
              : catchingUp
                ? "Catching up · Jump to latest"
                : "You're viewing older messages · Jump to latest"}
            <Icon
              name="arrow"
              size={14}
              style={{ transform: "rotate(90deg)" }}
              className="ml-1 inline"
            />
          </>
        )}
      </button>
    </div>
  );
}

function DayDivider({ ts }: { ts: number }) {
  // "Today" over today's messages becomes "Yesterday" at midnight, open or not.
  useToday();
  const day = formatDay(ts);
  // A separator's contents are not read out, so the day is its name.
  return (
    <div className="relative my-4 flex items-center gap-2 px-4" role="separator" aria-label={day}>
      <div className="h-px flex-1 bg-edge" />
      <span className="text-[12px] font-semibold text-ink-faint">{day}</span>
      <div className="h-px flex-1 bg-edge" />
    </div>
  );
}

/**
 * How a conversation begins: what it is, and — while it has nothing in it
 * yet — the first useful things to do there, rather than an empty page.
 */
function ChannelIntro({
  channelId,
  empty,
  onInvite,
  onDetails,
  onOpenProfile,
}: {
  channelId: ID;
  empty: boolean;
  onInvite?: () => void;
  onDetails?: () => void;
  onOpenProfile?: (userId: ID) => void;
}) {
  const channel = useWorkspace((s) => s.channels[channelId]);
  const users = useWorkspace((s) => s.users);
  const selfId = useWorkspace((s) => s.self?.id);
  if (!channel) return null;
  const room = isRoom(channel.type);
  const others = (channel.memberIds ?? []).filter((id) => id !== selfId);
  const name = room
    ? `#${channel.name}`
    : others.map((id) => users[id]?.displayName ?? "unknown").join(", ") || "Just you";
  const person = !room && others.length === 1 ? users[others[0]!] : undefined;
  // A direct message opens with the person it is with, so both their
  // picture and their name open their profile, as an author's do.
  const openPerson = person && onOpenProfile ? () => onOpenProfile(person.id) : undefined;
  const profileLabel = person ? `View ${person.displayName}'s profile` : "";
  return (
    <div className="animate-message-in px-4 pb-2 pt-8">
      <div className="mb-3 flex items-center gap-3">
        {person && openPerson ? (
          <Tooltip label={profileLabel}>
            <button
              aria-label={profileLabel}
              onClick={openPerson}
              className="rounded-full transition-opacity hover:opacity-80"
            >
              <Avatar user={person} size={68} />
            </button>
          </Tooltip>
        ) : person ? (
          <Avatar user={person} size={68} />
        ) : (
          <span className="intro-tile flex size-[68px] items-center justify-center rounded-2xl">
            <Icon
              name={
                !room
                  ? "friends"
                  : channel.whoCanPost === "managers"
                    ? "megaphone"
                    : channel.type === "private"
                      ? "lock"
                      : "hash"
              }
              size={36}
            />
          </span>
        )}
      </div>
      <h2 className="text-3xl font-semibold tracking-tight">
        {openPerson ? (
          <button onClick={openPerson} className="text-left hover:underline">
            {name}
          </button>
        ) : (
          name
        )}
      </h2>
      <p className="mt-1.5 max-w-xl text-[16px] leading-relaxed text-ink-dim">
        {room
          ? channel.description || (
              <>
                This is the very beginning of <span className="text-ink">#{channel.name}</span>.
                {/* Asked of an empty channel only: once people have written, it is going. */}
                {empty && " Say something to get it going."}
              </>
            )
          : person
            ? "Your direct messages start here."
            : "This conversation is just between you. It starts here."}
      </p>
      {/* The picture and the name open the profile too, but nothing says so. */}
      {person && openPerson && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            onClick={openPerson}
            className="flex h-8 items-center gap-2 rounded-full border border-edge px-3 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink"
          >
            <Icon name="user" size={14} />
            View profile
          </button>
        </div>
      )}
      {empty && room && (onInvite || onDetails) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {onInvite && (
            <button
              onClick={onInvite}
              className="flex h-8 items-center gap-2 rounded-full border border-edge px-3 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink"
            >
              <Icon name="userPlus" size={14} />
              Invite people
            </button>
          )}
          {onDetails && !channel.description && (
            <button
              onClick={onDetails}
              className="flex h-8 items-center gap-2 rounded-full border border-edge px-3 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink"
            >
              <Icon name="edit" size={14} />
              Add a description
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Who is typing here, under the newest message. It reads who is typing, and
 * their names, itself: someone starting or stopping, or anyone renaming,
 * redraws this line and not every row above it. Its height never changes, and the
 * timeline's resize observer would keep the bottom in view if it did.
 */
function TypingLine({ channelId }: { channelId: ID }) {
  // One string, so the line redraws only when the names it shows change.
  const names = useWorkspace((s) => {
    const selfId = s.self?.id;
    return Object.keys(s.typing[channelId] ?? {})
      .filter((id) => id !== selfId)
      .map((id) => s.users[id]?.displayName ?? "someone")
      .join("\n");
  });
  const typers = names ? names.split("\n") : [];
  return (
    <div className="flex h-6 items-center px-5 pt-1 text-[12px] text-ink-faint">
      {/* Who is typing changes in place, rising out of a blur. */}
      <Swap on={typers.join()} text className="flex items-center gap-2">
        {typers.length > 0 && (
          <>
            <span aria-hidden="true" className="typing-dots inline-flex items-end">
              <span />
              <span />
              <span />
            </span>
            <span>
              <span className="font-medium text-ink-dim">{typers.slice(0, 3).join(", ")}</span>{" "}
              {typers.length === 1 ? "is" : "are"} typing…
            </span>
          </>
        )}
      </Swap>
    </div>
  );
}

function PendingRow({ nonce }: { nonce: string }) {
  const pending = usePendingSend(nonce);
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const selfId = useWorkspace((s) => s.self?.id);
  if (!pending) return null;
  return (
    <div className="animate-message-in py-0.5 pl-5 pr-12 opacity-60">
      {pending.replyTo && <ReplyQuote quote={pending.replyTo} users={users} channels={channels} />}
      <div className="flex gap-3.5">
        <div className="w-10 shrink-0" />
        <div className="bidi-text min-w-0 flex-1 text-[15px]">
          {pending.poll ? (
            <PendingPoll
              text={pending.text}
              poll={pending.poll}
              users={users}
              channels={channels}
            />
          ) : (
            // Coloured as it will be once sent, so the colours do not flicker off and on.
            pending.text && (
              <Mrkdwn text={pending.text} users={users} channels={channels} codeColours />
            )
          )}
          {pending.gif && <GifSlot gif={pending.gif} />}
          <PendingAttachments attachments={pending.attachments} progress={pending.uploadProgress} />
          {pending.forward && (
            <ForwardSlot
              forward={pending.forward}
              users={users}
              channels={channels}
              selfId={selfId}
            />
          )}
          <PendingStatus pending={pending} />
        </div>
      </div>
    </div>
  );
}
