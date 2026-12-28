import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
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
import { FADED_UNTIL_SENT, PendingStatus } from "./PendingStatus.js";
import { usePendingNonces, usePendingSend } from "../lib/pendingSends.js";
import { useRovingMessages } from "../lib/useRovingMessages.js";
import { useTimelineScroll } from "../lib/useTimelineScroll.js";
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

/** Load older and Load newer, at either end of what is loaded. */
const PAGE_BUTTON =
  "mx-auto my-2 block rounded-full border border-edge px-3 py-1 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink disabled:opacity-40";
/** The first steps a conversation's beginning offers. */
const INTRO_BUTTON =
  "flex h-8 items-center gap-2 rounded-full border border-edge px-3 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.04] hover:text-ink";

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
  // Chosen once, as for the other parts: a swap would draw them all again.
  const [parts] = useState(messageParts.loaded);
  const EphemeralRow = parts?.EphemeralRow ?? LazyEphemeralRow;
  const DroppedEphemeralsNotice = parts?.DroppedEphemeralsNotice ?? LazyDroppedEphemerals;
  const selfId = useWorkspace((s) => s.self?.id);
  const readBoundary = useRef({ channelId, seq: client.state.memberships[channelId] ?? 0 });
  if (readBoundary.current.channelId !== channelId)
    readBoundary.current = { channelId, seq: client.state.memberships[channelId] ?? 0 };
  // Marked unread from a message here: the New line moves up to it at once.
  // Reading on, as each message that comes in here does, draws nothing again.
  const markedUnread = useWorkspace((s) =>
    Math.min(s.memberships[channelId] ?? 0, readBoundary.current.seq),
  );
  if (markedUnread < readBoundary.current.seq) readBoundary.current.seq = markedUnread;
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

  const items = useWorkspace((s) => timelineMessages(s, channelId));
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

  // Where the view scrolls, and when it pages in more (useTimelineScroll).
  const {
    scroller,
    content,
    highlightRef,
    onScroll,
    away,
    unreadAbove,
    toNewest,
    toFirstUnread,
    requestHistory,
  } = useTimelineScroll({
    channelId,
    readActive,
    highlightMessageId,
    readBoundary,
    timeline,
    loadingHistory,
    historyError,
    items,
    pending: channelPending.length,
    firstUnread,
    selfId,
  });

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
  }, [channelId, content]);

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
            className={PAGE_BUTTON}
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
            <TimelineRow
              key={msg.id}
              rowRef={msg.id === highlightMessageId ? highlightRef : undefined}
              className={
                arrived.current.has(msg.id)
                  ? msg.userId === selfId
                    ? "animate-sent"
                    : "animate-message-in"
                  : undefined
              }
              channelId={channelId}
              deletedEdits={deletedEdits[i]!.map((gone) => gone.id).join(" ")}
              newDay={newDay}
              newLine={i === firstUnread}
              message={msg}
              compact={compact}
              onOpenThread={onOpenThread}
              onChannelClick={onChannelClick}
              onOpenImage={openImage}
              onOpenProfile={onOpenProfile}
              highlighted={msg.id === highlightMessageId}
            />
          );
        })}
        {deletedEdits[items.length]!.map((gone) => (
          <DeletedEditNote key={gone.id} channelId={channelId} messageId={gone.id} />
        ))}
        {timeline?.hasMoreNewer && (
          <button
            className={PAGE_BUTTON}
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

/**
 * One message, with what goes above it: the day, the New line, and a note for
 * an edit whose message went from here. Drawn again only when one of those
 * changes, so a message coming in does not redo the hundreds before it.
 */
const TimelineRow = memo(function TimelineRow({
  rowRef,
  className,
  channelId,
  deletedEdits,
  newDay,
  newLine,
  ...item
}: {
  rowRef: RefObject<HTMLDivElement | null> | undefined;
  /** How it arrives, for one that came in while the reader was at the newest. */
  className: string | undefined;
  channelId: ID;
  /** The deleted messages whose unsaved edits show above it, by id and space apart. */
  deletedEdits: string;
  newDay: boolean;
  newLine: boolean;
} & Pick<
  ComponentProps<typeof MessageItem>,
  | "message"
  | "compact"
  | "onOpenThread"
  | "onChannelClick"
  | "onOpenImage"
  | "onOpenProfile"
  | "highlighted"
>) {
  return (
    <div ref={rowRef} data-mid={item.message.id} className={className}>
      {deletedEdits &&
        deletedEdits
          .split(" ")
          .map((id) => <DeletedEditNote key={id} channelId={channelId} messageId={id} />)}
      {newDay && <DayDivider ts={item.message.createdAt} />}
      {newLine && (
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
      <MessageItem {...item} />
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
          <button onClick={openPerson} className={INTRO_BUTTON}>
            <Icon name="user" size={14} />
            View profile
          </button>
        </div>
      )}
      {empty && room && (onInvite || onDetails) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {onInvite && (
            <button onClick={onInvite} className={INTRO_BUTTON}>
              <Icon name="userPlus" size={14} />
              Invite people
            </button>
          )}
          {onDetails && !channel.description && (
            <button onClick={onDetails} className={INTRO_BUTTON}>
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
    <div className="animate-message-in py-0.5 pl-5 pr-12">
      {pending.replyTo && (
        <div className="opacity-60">
          <ReplyQuote quote={pending.replyTo} users={users} channels={channels} />
        </div>
      )}
      <div className="flex gap-3.5">
        <div className="w-10 shrink-0" />
        <div className={`bidi-text min-w-0 flex-1 text-[15px] ${FADED_UNTIL_SENT}`}>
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
