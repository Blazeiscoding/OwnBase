import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ID, Message } from "@ownbase/protocol";
import type { ChannelTimeline } from "@ownbase/client-core";
import { useClient } from "../context.js";
import {
  rememberReadingPosition,
  rememberedReadingPosition,
  type ReadingPosition,
} from "./route.js";

/**
 * Where a conversation's timeline scrolls to, and when it pages in more.
 *
 * The view is in one of four modes. Three fields say which, kept in one place
 * (`ScrollState`) and changed only by the transitions listed here:
 *
 * | Mode      | following | place     | jumping | What moves the view                        |
 * | --------- | --------- | --------- | ------- | ------------------------------------------ |
 * | following | true      | null      | false   | the bottom stays in view as messages come, |
 * |           |           |           |         | sends go out and the scroller changes size |
 * | reading   | false     | null      | false   | nothing: the reader is left where they are |
 * | restoring | (either)  | the place | false   | the remembered message, once it renders    |
 * | jumping   | (either)  | null      | true    | the linked message, centred as it renders  |
 *
 * `following` stays what the reader's own scrolling says while the view is
 * held, so a held view at the bottom still reads what it shows. A jump keeps
 * the view off the bottom for as long as its message is highlighted, and an
 * anchored window (newer messages not loaded) never follows either.
 *
 * Loading older messages is not a mode but rides on any of them: the top row
 * as the request goes out (`older`) is put back after each render until the
 * page has arrived, so the rows above push nothing down.
 *
 * Transitions:
 * - opening a conversation: `restoring` when Back, Forward or a reload
 *   remembered a place in it, else `following`. A jump opens `jumping`.
 * - a fresh snapshot replacing its history, after a long absence: as opening.
 * - the reader scrolls: `following` from where they are, the bottom 60 px.
 * - a send of your own, the pill to the newest, or Jump to latest: `following`.
 * - opening with more unread than fits: `reading`, at the New line.
 * - the remembered message renders: back to the reader's own mode there;
 *   loaded without it: `following`.
 * - a jump's message renders: `jumping` until its scroll events settle, half
 *   a second, or the jump is left; then nothing holds the view. A place still
 *   waiting is dropped, since the jump is the newer request.
 */
interface ScrollState {
  /** At the newest, within 60 px of the bottom. */
  following: boolean;
  /** The place Back, Forward or a reload waits to put back, once its message renders. */
  place: ReadingPosition | null;
  /** A jump's own scrolling has not settled, so it is not taken for the reader's. */
  jumping: boolean;
  /** The top message as older ones load above it, put back after each render. */
  older: Anchor | null;
  /** The scroller's position at the last scroll event, to tell down from up. */
  top: number;
}

interface Anchor {
  id: string;
  /** Distance from the top of the viewport to the top of that row. */
  offset: number;
}

/**
 * The first row of `list` reaching into the viewport, and where it currently
 * sits. Found by halves, as this is asked on every frame of a scroll.
 */
function topAnchor(el: HTMLElement, list: HTMLElement): Anchor | null {
  const parts = list.children as HTMLCollectionOf<HTMLElement>;
  const top = el.scrollTop;
  let from = 0;
  let to = parts.length;
  // What follows the newest message, such as who is typing, may take no room.
  while (to > 0 && !parts[to - 1]!.dataset.mid) to--;
  while (from < to) {
    const middle = (from + to) >> 1;
    const part = parts[middle]!;
    if (part.offsetTop + part.offsetHeight > top) to = middle;
    else from = middle + 1;
  }
  // What is no message, such as Load older messages, is passed over.
  for (let row = parts[from]; row; row = row.nextElementSibling as HTMLElement | undefined)
    if (row.dataset.mid) return { id: row.dataset.mid, offset: row.offsetTop - top };
  return null;
}

/** Puts that row back where it was, whatever changed around it. */
function restoreAnchor(el: HTMLElement, anchor: Anchor | null): void {
  if (!anchor) return;
  const row = el.querySelector<HTMLElement>(`[data-mid="${CSS.escape(anchor.id)}"]`);
  if (row) el.scrollTop = row.offsetTop - anchor.offset;
}

/** How far the bottom of what the scroller holds is below its view. */
const below = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;

/** The red New line above the first unread message. */
const NEW_LINE = '[role="separator"][aria-label="New messages"]';

const smooth = (): ScrollBehavior =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";

export interface TimelineScrollInput {
  channelId: ID;
  readActive: boolean;
  /** When set, scroll to this message, which the timeline highlights. */
  highlightMessageId: ID | null | undefined;
  /** The seq read up to as the conversation opened. */
  readBoundary: RefObject<{ channelId: ID; seq: number }>;
  timeline: ChannelTimeline | undefined;
  /** A page of history being loaded, or failed; not the newest, which has its own pill. */
  loadingHistory: string | null;
  historyError: string | null;
  items: Message[];
  /** How many sends of yours are waiting in this conversation. */
  pending: number;
  firstUnread: number;
  selfId: ID | undefined;
}

export function useTimelineScroll({
  channelId,
  readActive,
  highlightMessageId,
  readBoundary,
  timeline,
  loadingHistory,
  historyError,
  items,
  pending,
  firstUnread,
  selfId,
}: TimelineScrollInput) {
  const client = useClient();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const scroll = useRef<ScrollState>({
    following: true,
    place: null,
    jumping: false,
    older: null,
    top: 0,
  }).current;
  const newestId = items.at(-1)?.id;
  /**
   * Scrolled up from the newest, and how many have come in since, which the
   * pill at the bottom offers to go down to (Slack's "New messages").
   */
  const [away, setAway] = useState<{ newer: number } | null>(null);
  /** The New line is above what is on screen, so the pill at the top offers it. */
  const [unreadAbove, setUnreadAbove] = useState(false);
  /**
   * The opening load this view is waiting for, until another conversation
   * opens; the conversation whose first load has finished; and the one whose
   * opening place is settled.
   */
  const opening = useRef<{ ticket: object | null; loaded: ID | null; placed: ID | null }>({
    ticket: null,
    loaded: null,
    placed: null,
  }).current;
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
      const [el, list] = [scroller.current, content.current];
      const anchor = kind === "older" && el && list ? topAnchor(el, list) : null;
      if (kind === "newer") {
        void client.history.loadNewer(channelId);
        return;
      }
      const ticket = {};
      if (kind === "initial") opening.ticket = ticket;
      const load = client.history.loadTimeline(channelId, {
        older: kind === "older",
        // More missed than one page holds opens at the first of them, not the
        // newest, unless the reader was somewhere else.
        unreadAfter: readBoundary.current.seq,
        around: scroll.place?.messageId,
      });
      if (anchor && client.state.timelineStatus[channelId]?.loading === "older")
        scroll.older = anchor;
      if (kind === "initial")
        void load.then(() => {
          if (opening.ticket === ticket && client.state.timelines[channelId]?.loaded) {
            opening.loaded = channelId;
            // The rows have drawn already, so the New line is placed by this render.
            lookForPosition();
          }
        });
    },
    [client, channelId, scroll, opening, readBoundary],
  );

  useEffect(() => {
    scroll.older = null;
    setAway(null);
    setUnreadAbove(false);
    // A jump anchors the view. Arriving by Back, Forward or a reload returns
    // to where the conversation was being read; anything else tails the newest.
    const open = () => {
      const position = rememberedReadingPosition(client.baseUrl, channelId);
      scroll.place = position;
      scroll.following = position === null;
      if (position) lookForPosition();
      requestHistory("initial");
    };
    if (!highlightMessageId) open();
    client.history.reopen = () => {
      opening.loaded = opening.placed = null;
      readBoundary.current.seq = client.state.memberships[channelId] ?? 0;
      open();
    };
    return () => {
      opening.ticket = client.history.reopen = null;
    };
  }, [client, channelId, highlightMessageId, requestHistory, scroll, opening, readBoundary]);

  // Sending brings you down to what you sent, as Discord and Slack do: a reply
  // to something far up would otherwise land out of sight, and stay unread.
  const sends = useRef(pending);
  useLayoutEffect(() => {
    if (pending > sends.current) scroll.following = true;
    sends.current = pending;
  }, [pending, scroll]);

  // Keep the view pinned to the newest message unless the user scrolled up.
  // An anchored view must never be yanked to the bottom: that both loses the
  // jumped-to message and reads as a scroll-to-bottom, which pages forward.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || highlightMessageId || timeline?.hasMoreNewer) return;
    // Jump to latest has landed: that is where the reader asked to be.
    if (client.state.timelineStatus[channelId]?.loading === "latest") scroll.following = true;
    if (scroll.following) el.scrollTop = el.scrollHeight;
  }, [
    items.length,
    newestId,
    pending,
    client,
    channelId,
    highlightMessageId,
    timeline?.hasMoreNewer,
    scroll,
  ]);

  // A new message is not the only thing that moves the bottom out of view.
  // Opening a side panel or resizing the window changes the scroller's size,
  // and messages rewrapping to the new width, or a reaction added to the last
  // one, change the size of what it holds. Neither runs the effect above, so a
  // reader at the bottom would find the newest message under the composer.
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!scroll.following || highlightMessageId || timeline?.hasMoreNewer) return;
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [highlightMessageId, timeline?.hasMoreNewer, scroll]);

  // Opening a conversation with more unread than fits starts at the New line,
  // as Slack does, rather than at the newest with the first unread far above.
  // Once, after its first load; not after a jump or a remembered place.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- waits for the first load, known only from refs, so it runs after every render; opening.placed makes it act once per conversation
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || opening.placed === channelId || opening.loaded !== channelId) return;
    opening.placed = channelId;
    // A window opened at the first unread is not the newest, and is placed too.
    if (highlightMessageId || scroll.place) return;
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
    scroll.following = false;
    scroll.top = el.scrollTop;
    setAway({ newer: 0 });
  });

  // Messages that come in while the reader is scrolled up are counted for the pill.
  const newestSeen = useRef<{ channelId: ID; id?: ID } | null>(null);
  useEffect(() => {
    const newest = newestId;
    const before = newestSeen.current;
    newestSeen.current = { channelId, id: newest };
    if (!before || before.channelId !== channelId || !before.id || !newest) return;
    if (scroll.following || timeline?.hasMoreNewer) return;
    const since = before.id;
    const fresh = items.filter((m) => m.id > since && m.userId !== selfId).length;
    if (fresh > 0) setAway((was) => ({ newer: (was?.newer ?? 0) + fresh }));
  }, [channelId, newestId, items, selfId, timeline?.hasMoreNewer, scroll]);

  /** The conversation whose New line has been on screen; its pill is not offered again. */
  const lineSeen = useRef<ID | null>(null);
  const hasLine = firstUnread !== -1;
  const checkUnreadAbove = useCallback(
    (el: HTMLElement) => {
      // Most scrolling is with nothing new, which needs no looking for.
      const line = hasLine ? el.querySelector<HTMLElement>(NEW_LINE) : null;
      const box = el.getBoundingClientRect();
      const at = line?.getBoundingClientRect();
      if (at && at.bottom >= box.top + 4 && at.top <= box.bottom) lineSeen.current = channelId;
      const above = !!at && at.bottom < box.top + 4 && lineSeen.current !== channelId;
      setUnreadAbove((was) => (was === above ? was : above));
    },
    [channelId, hasLine],
  );
  useEffect(() => {
    if (scroller.current) checkUnreadAbove(scroller.current);
  }, [channelId, firstUnread, items.length, checkUnreadAbove]);

  function toNewest() {
    const el = scroller.current;
    if (!el) return;
    scroll.following = true;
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
  const last = useRef<{ channelId: ID | null; firstId: ID | null; height: number }>({
    channelId: null,
    firstId: null,
    height: 0,
  }).current;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const firstId = items[0]?.id ?? null;
    // Message ids sort lexicographically, so a *later* first id means the top
    // was trimmed, while an earlier one means older messages were prepended.
    // Comparing across a channel switch would be meaningless.
    const trimmedTop =
      last.channelId === channelId &&
      last.firstId !== null &&
      firstId !== null &&
      firstId > last.firstId;
    if (trimmedTop && !scroll.following && loadingHistory !== "older") {
      el.scrollTop -= last.height - el.scrollHeight;
    }
    last.firstId = firstId;
    last.channelId = channelId;
    last.height = el.scrollHeight;
  });

  // Restore after React commits both the rows and the loading indicator. Doing
  // this before removing the indicator shifts the reader by its height.
  useLayoutEffect(() => {
    if (scroll.older && scroller.current) restoreAnchor(scroller.current, scroll.older);
    if (loadingHistory === null) scroll.older = null;
  });

  // Bring the jumped-to message into view once it has rendered. After the
  // effects above, which move the scroller for rows trimmed or loaded.
  useLayoutEffect(() => {
    if (!highlightMessageId) return;
    scroll.following = false;
    scroll.jumping = true;
    // Dropped here, before the effect below would put it back over the jump.
    scroll.place = null;
    highlightRef.current?.scrollIntoView({ block: "center" });
    // The browser sends the scroll events this causes a frame or more later,
    // and none says they are over; until then they are not the reader's.
    const settled = () => {
      scroll.jumping = false;
      scroll.top = scroller.current?.scrollTop ?? 0;
    };
    const timer = setTimeout(settled, 500);
    // Left sooner, the jump is over too; a render that only adds rows starts it again.
    return () => {
      clearTimeout(timer);
      settled();
    };
  }, [highlightMessageId, items.length, scroll]);

  // The scroller is reused across channels, so its position carries over.
  useEffect(() => {
    scroll.top = scroller.current?.scrollTop ?? 0;
  }, [channelId, scroll]);

  // Put the reader back where this entry says, once that message is on
  // screen. If the conversation has loaded without it, read from the newest.
  useLayoutEffect(() => {
    const position = scroll.place;
    const el = scroller.current;
    if (!position || !el) return;
    if (el.querySelector(`[data-mid="${CSS.escape(position.messageId)}"]`)) {
      scroll.place = null;
      restoreAnchor(el, { id: position.messageId, offset: position.offset });
      scroll.following = below(el) < 60;
      scroll.top = el.scrollTop;
      return;
    }
    if (timeline?.loaded && loadingHistory === null) {
      scroll.place = null;
      scroll.following = true;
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
      !scroll.following ||
      !document.hasFocus() ||
      document.visibilityState !== "visible"
    )
      return;
    client.readMarks.readLoadedTail(channelId);
  }, [readActive, client, channelId, scroll]);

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
    scroll.following = below(el) < 60;
    readVisibleTail();
    // A screen or more up, the pill offers the way back down; at the bottom it goes.
    const farUp = below(el) > el.clientHeight;
    if (scroll.following) setAway((was) => (was ? null : was));
    else if (farUp) setAway((was) => was ?? { newer: 0 });
    checkUnreadAbove(el);
    // Not while a position waits to be put back: that would overwrite it.
    if (!scroll.place) {
      const list = content.current;
      const atNewest = scroll.following && !timeline?.hasMoreNewer;
      const anchor = atNewest || !list ? null : topAnchor(el, list);
      reading.current = {
        channelId,
        position: anchor ? { messageId: anchor.id, offset: anchor.offset } : null,
      };
      noteReading(false);
    }

    // Page forward only when the user actively scrolls down to the bottom of
    // an anchored view — otherwise a window shorter than the viewport would
    // cascade through every page back to the tail on its own.
    const scrolledDown = el.scrollTop > scroll.top + 1;
    const atBottom = below(el) < 80;
    scroll.top = el.scrollTop;
    if (scrolledDown && atBottom && !scroll.jumping && timeline?.hasMoreNewer && !historyError) {
      requestHistory("newer");
    }

    if (el.scrollTop < 400 && timeline?.hasMore && !historyError) {
      requestHistory("older");
    }
  }

  return {
    scroller,
    content,
    highlightRef,
    onScroll,
    away,
    unreadAbove,
    toNewest,
    toFirstUnread,
    requestHistory,
  };
}
