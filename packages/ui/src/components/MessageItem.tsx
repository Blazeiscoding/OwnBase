import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { writeClipboard } from "../lib/useCopy.js";
import {
  canDeleteMessage,
  editRefusal,
  namesUser,
  pageLink,
  type FileMeta,
  type ID,
  type Message,
} from "@ownbase/protocol";
import { ApiError, draftKey, forwardSource, groupIdsOf, selfMay } from "@ownbase/client-core";
import { failureText } from "../lib/failure.js";
import { OpenMessageContext, useClient, useWorkspace, useWorkspaceParts } from "../context.js";
import { onlyEmoji } from "../lib/emoji.js";
import { formatFull, formatTime } from "../lib/format.js";
import { formatReminderTime, reminderPresets } from "../lib/schedule.js";
import { useMessageReferences } from "../lib/messageReferences.js";
import { preloadable } from "../lib/preloadable.js";
import { startReply } from "../lib/replyTarget.js";
import { nearestComposer, refocusComposer, useEditRequest } from "../lib/editRequest.js";
import { useLongPress } from "../lib/useLongPress.js";
import { useFocusAfterRender } from "../lib/keys.js";
import { showOriginal as untranslate, useTranslation } from "../lib/ai.js";
import { Avatar } from "./Avatar.js";
import { MessageAttachments } from "./Attachments.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { CustomEmojiImage, customEmojiFor, useCustomEmoji } from "./CustomEmoji.js";
import { useShareableServer } from "./ShareableServer.js";
import { Dialog } from "./Dialog.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import {
  TOOLBAR,
  actionIcon,
  actionLabel,
  keyAction,
  messageAction,
  moreItems,
  touchItems,
  type MessageActionContext,
} from "../lib/messageActions.js";
import { CountBadge, useChanges } from "./Motion.js";
import { ReplyQuote } from "./ReplyQuote.js";
import { ForwardSlot } from "./ForwardSlot.js";
import { useForward } from "./ForwardHost.js";
import { LinkPreviews } from "./LinkPreviews.js";
import { GifSlot, LazyCallNote, messageParts } from "./GifSlot.js";
import { LinkedMessages } from "./LinkedMessages.js";
import { PollCard } from "./Polls.js";
import { LazyDialog, lazyView } from "./LazyView.js";
import { useConfirm } from "./Confirm.js";
import { Tooltip } from "./Tooltip.js";
import { useToast } from "./Toast.js";

// Editing a sent message is now and then, so the editor loads on first use.
const MessageEditor = lazy(() =>
  import("./MessageEditor.js").then((module) => ({ default: module.MessageEditor })),
);
// A reaction beyond the three the toolbar offers: its picker is fetched as the
// workspace opens, and drawn directly once here, not after a loading state.
const reactionPicker = preloadable(() => import("./ReactionPicker.js"));
const LazyReactionPicker = lazy(() =>
  reactionPicker.load().then((module) => ({ default: module.ReactionPicker })),
);
function ReactionPicker(props: ComponentProps<typeof LazyReactionPicker>) {
  // Chosen once: a swap would start its search over.
  const [Loaded] = useState(() => reactionPicker.loaded()?.ReactionPicker ?? LazyReactionPicker);
  return <Loaded {...props} />;
}
const TimePopover = lazy(() =>
  import("./TimePopover.js").then((module) => ({ default: module.TimePopover })),
);
// Reporting a message is rarer still (E12).
const ReportMessageDialog = lazyView(() =>
  import("./ReportMessageDialog.js").then((module) => ({ default: module.ReportMessageDialog })),
);

/** The three reactions most messages get; the picker has the rest. */
const QUICK_REACTIONS = ["👍", "❤️", "😂"];
/** The row a long press offers on a phone, where a thumb has room for more. */
const SHEET_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🙏"];

interface Props {
  message: Message;
  compact: boolean;
  inThread?: boolean;
  onOpenThread?: (rootId: ID) => void;
  onChannelClick?: (id: ID) => void;
  onOpenImage?: (file: FileMeta, gallery?: FileMeta[]) => void;
  onOpenProfile?: (userId: ID) => void;
  /** Briefly flagged after jumping here from search, pins or a link. */
  highlighted?: boolean;
}

/**
 * A message; or, from someone this account blocked (E12), a line saying so,
 * which shows it on request. It keeps its place for the arrow keys and links.
 */
export const MessageItem = memo(function MessageItem(props: Props) {
  const blocked = useWorkspace((s) => s.blocked.includes(props.message.userId));
  const [shown, setShown] = useState(false);
  if (!blocked || shown) return <MessageRow {...props} />;
  return (
    <div
      role="article"
      data-message-id={props.message.id}
      aria-label="Message from someone you blocked"
      tabIndex={0}
      className={`message-row py-0.5 pl-4 pr-12 ${props.compact ? "" : "mt-4"}`}
    >
      <div className="flex items-center gap-4">
        <span aria-hidden="true" className="flex w-10 shrink-0 justify-center text-ink-faint">
          <Icon name="ban" size={14} />
        </span>
        <p className="text-[13px] text-ink-faint">
          Message from someone you blocked ·{" "}
          <button
            type="button"
            onClick={() => setShown(true)}
            className="underline-offset-2 hover:text-ink hover:underline"
          >
            Show
          </button>
        </p>
      </div>
    </div>
  );
});

const MessageRow = memo(function MessageRow({
  message,
  compact,
  inThread,
  onOpenThread,
  onChannelClick,
  onOpenImage,
  onOpenProfile,
  highlighted,
}: Props) {
  // A note about a call nobody answered is rare (E10), so it comes as the workspace opens.
  const CallNote = messageParts.loaded()?.CallNote ?? LazyCallNote;
  const client = useClient();
  const confirm = useConfirm();
  // Only what this row shows, so a change to anyone or anything else does not
  // render it again; your own role decides what you may do to it.
  const { users, channels } = useMessageReferences(message);
  const {
    selfId,
    customEmoji,
    canDelete,
    mayPin,
    threadMuted,
    reminder,
    translates,
    isSaved,
    userGroups,
  } = useWorkspaceParts((s) => ({
    selfId: s.self?.id,
    customEmoji: s.customEmoji,
    canDelete: canDeleteMessage(s.self, message),
    mayPin: selfMay(s, "pinMessage"),
    threadMuted: s.threadFollows[message.id]?.muted === true,
    reminder: s.reminders[message.id] ?? null,
    translates: s.ai?.translation === true,
    isSaved: !!s.saved[message.id],
    userGroups: s.userGroups,
  }));
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const forwarding = useForward();
  const translation = useTranslation(message.id, message.text);
  const [reminding, setReminding] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // The toolbar shows on hover; while its menu is open it stays, so the menu
  // has a trigger to hang from and focus has somewhere to return to.
  const [moreOpen, setMoreOpen] = useState(false);
  /**
   * The pointer is on this row, or focus is in it, or its menu was opened:
   * only then is the toolbar made. It shows by the stylesheet, on hover and on
   * focus, as before; this only spares the rows nobody is pointing at their
   * nine buttons and six icons each, which was two thirds of every row and of
   * what a long conversation held.
   */
  const [reached, setReached] = useState(false);
  /**
   * Its menu, or a dialog opened from it, has the pointer and focus for now.
   * The toolbar stays meanwhile, so focus has its button to come back to.
   */
  const away =
    moreOpen || picking || reminding || reporting || deleting || forwarding?.rowId === message.id;
  /** The touch menu, opened by its button or by holding the message. */
  const [touchMenu, setTouchMenu] = useState(false);
  /** The reactions it had when drawn; any other one pops in as it comes. */
  const [firstReactions] = useState(() => new Set(message.reactions.map((g) => g.emoji)));
  const row = useRef<HTMLDivElement>(null);
  // Holding a message opens its actions, as phones do everywhere else. A
  // press on a control or a link stays that control's.
  const hold = useLongPress(editing ? undefined : () => setTouchMenu(true), {
    skip: (target) => !!target.closest("button, a, input, textarea, video, audio"),
  });
  const focusAfterRender = useFocusAfterRender();
  /**
   * The message box to type in once this row has gone after a deletion asked
   * from it: the row, and the menu button focus went back to, go only when the
   * deletion comes back from the server.
   */
  const afterDeletion = useRef<HTMLTextAreaElement | null | undefined>(undefined);
  useEffect(
    () => () => {
      if (afterDeletion.current !== undefined) refocusComposer(afterDeletion.current);
    },
    [],
  );
  const shareable = useShareableServer();
  const author = users[message.userId];
  const profileLabel = author ? `View ${author.displayName}'s profile` : "View profile";
  const mine = message.userId === selfId;
  const editable = editRefusal(selfId, message) === null;
  // The Drafts list asks for this to finish an unsaved edit.
  useEditRequest(message.id, editable, () => setEditing(true));
  // The groups this account is in now (J13): one joined later highlights old mentions too.
  const myGroups = useMemo(
    () => (selfId ? groupIdsOf({ userGroups }, selfId) : []),
    [userGroups, selfId],
  );
  const mentionsMe = !!selfId && namesUser(message, selfId, myGroups);
  const toast = useToast();
  const openMessage = useContext(OpenMessageContext);
  // Answered in place in the conversation it is shown in: the channel, or
  // inside a thread its replies. The thread's first message is the thread.
  const canReply = !(inThread && message.threadRootId === null);
  /** Shift, as in Discord, answers without notifying the author. */
  function reply(ping = true) {
    startReply(
      client,
      draftKey(message.channelId, inThread ? message.threadRootId : null),
      message,
      ping,
    );
  }
  /** Brings the message this one answers into view: in place when it is shown, else by a jump. */
  function showOriginal(byKeyboard: boolean) {
    const id = message.replyTo!.id;
    const shown = row.current
      ?.closest("main, aside")
      ?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!shown) {
      openMessage?.(message.channelId, id);
      return;
    }
    shown.scrollIntoView({ block: "center" });
    shown.classList.remove("reply-flash");
    void shown.offsetWidth;
    shown.classList.add("reply-flash");
    if (byKeyboard) shown.focus({ preventScroll: true });
  }

  /**
   * These toggles are optimistic and undo themselves when the server refuses.
   * The row that started one is hover-only and may be gone by the time the
   * refusal arrives, so the notice carries the news and the second attempt.
   */
  function reportRefusal(failure: string, run: () => Promise<ApiError | null>) {
    void run().then((error) => {
      if (!error) return;
      toast({
        message: failureText(failure, error),
        action: { label: "Try again", run: () => reportRefusal(failure, run) },
      });
    });
  }

  /** A link that opens anywhere: in a browser at the web client, and in place inside the app. */
  const link = () =>
    pageLink(shareable.serverUrl, {
      kind: "message",
      channelId: message.channelId,
      messageId: message.id,
    });
  /** Whether this person's own reaction is already `emoji`, which choosing it again takes back. */
  const reactedWith = (emoji: string) =>
    !!selfId && message.reactions.some((g) => g.emoji === emoji && g.userIds.includes(selfId));
  function react(emoji: string) {
    reportRefusal("That reaction did not go through.", () =>
      client.messages.toggleReaction(message, emoji),
    );
  }
  function toggleSaved() {
    // Trying again repeats this intent, whatever the state is by then.
    const save = !isSaved;
    reportRefusal(
      save ? "Could not save that for later." : "Could not remove that from Saved.",
      () => client.messages.toggleSaved(message.id, save),
    );
  }
  function markUnread() {
    // Inside a thread this is the thread's own unread state, and the root
    // shown at the top of the panel is itself the thread.
    if (inThread)
      client.readMarks.markThreadUnread(message.threadRootId ?? message.id, message.seq);
    else client.readMarks.markUnread(message.channelId, message.seq);
    // The row in the sidebar does not show it for the open conversation, so say so.
    toast({ message: "Marked unread from here.", kind: "success" });
  }
  function remind(at: Date) {
    setReminding(false);
    const when = at.getTime();
    void client.messages.setReminder(message.id, when).then((error) =>
      toast(
        !error
          ? { message: `Reminder set for ${formatReminderTime(when)}.`, kind: "success" }
          : {
              message: failureText("Could not set that reminder.", error),
              action: { label: "Try again", run: () => remind(at) },
            },
      ),
    );
  }
  function finishReminder() {
    void client.messages.cancelReminder(message.id).then((error) => {
      if (error)
        toast({
          message: failureText("Could not remove that reminder.", error),
          action: { label: "Try again", run: finishReminder },
        });
    });
  }
  function togglePin() {
    reportRefusal(
      message.pinned ? "Could not unpin that message." : "Could not pin that message.",
      () => client.messages.togglePin(message),
    );
  }
  /** Typing carries on in the message box once the editor has gone. */
  function closeEditor() {
    const box = nearestComposer(row.current);
    setEditing(false);
    focusAfterRender(() => {
      refocusComposer(box);
      return null;
    });
  }
  async function deleteMessage() {
    if (deleting) return;
    const box = nearestComposer(row.current);
    const go = await confirm({
      title: "Delete this message?",
      body: "Everyone in the conversation stops seeing it.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!go) return;
    setDeleting(true);
    setDeleteError(null);
    const refused = await client.deleteMessage(message.id);
    setDeleting(false);
    // A refusal is an answer, such as a message kept for the workspace's
    // records (P12); anything else may have gone through.
    if (refused)
      setDeleteError(
        refused.status >= 400 && refused.status < 500
          ? failureText("The message was not deleted.", refused, "Try again.")
          : "Could not tell if the message was deleted. Check your connection, then try again.",
      );
    else afterDeletion.current = box;
  }
  function copyLink() {
    // The menu has closed by now, so a notice says whether it worked.
    void writeClipboard(link()).then((ok) =>
      toast(
        ok ? { message: "Link copied.", kind: "success" } : { message: "Could not copy the link." },
      ),
    );
  }
  function copyText() {
    const shown = row.current?.querySelector<HTMLElement>(".message-text");
    const text = shown?.innerText ?? shown?.textContent ?? "";
    void writeClipboard(text).then((ok) =>
      toast(
        ok ? { message: "Text copied.", kind: "success" } : { message: "Could not copy the text." },
      ),
    );
  }
  const forwarded = forwardSource(message);
  const actions: MessageActionContext = {
    message,
    inThread: !!inThread,
    mine,
    editable,
    canReply,
    canDelete,
    canPin: mayPin,
    canForward: !!forwarded && !!forwarding,
    saved: isSaved,
    threadMuted,
    reminder,
    deleting,
    canTranslate: translates && !mine && !!message.text.trim() && !message.call && !message.poll,
    translated: !!translation,
    reply,
    openThread: () => onOpenThread?.(message.id),
    pickReaction: () => setPicking(true),
    copyText,
    copyLink,
    // What the dialog passes on, as it was when Forward was chosen.
    forward: () => forwarded && forwarding?.open(message.id, forwarded),
    toggleSaved,
    remind: () => setReminding(true),
    finishReminder,
    markUnread,
    toggleThreadMute: () =>
      reportRefusal(
        threadMuted ? "Could not unmute that thread." : "Could not mute that thread.",
        () => client.readMarks.setThreadMute(message.id, !threadMuted),
      ),
    togglePin,
    edit: () => setEditing(true),
    report: () => setReporting(true),
    delete: () => void deleteMessage(),
    toggleTranslation: () =>
      translation
        ? untranslate(message.id)
        : void import("../lib/translate.js").then((module) => module.translate(client, message)),
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a message is a Tab stop in the feed and takes its own shortcut keys
    <div
      ref={row}
      role="article"
      data-message-id={message.id}
      aria-label={`Message from ${author?.displayName ?? "unknown"}`}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || event.defaultPrevented || editing) return;
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        const run = keyAction(event.key, actions);
        if (!run) return;
        event.preventDefault();
        run.run(actions, false);
      }}
      {...hold}
      onPointerEnter={(event) => {
        // A finger has no hover, and its actions are in the menu of their own.
        if (event.pointerType !== "touch") setReached(true);
      }}
      onPointerLeave={(event) => {
        if (away || event.currentTarget.contains(document.activeElement)) return;
        setReached(false);
      }}
      onFocus={() => setReached(true)}
      onBlur={(event) => {
        // Focus going elsewhere in the row, or the pointer still here, keeps it.
        if (away || event.currentTarget.contains(event.relatedTarget)) return;
        if (!event.currentTarget.matches(":hover")) setReached(false);
      }}
      className={`message-row group relative py-0.5 pl-4 pr-12 transition-colors duration-75 hover:bg-ink/[0.03] ${
        compact ? "" : "mt-4"
      } ${moreOpen ? "bg-ink/[0.03]" : ""} ${
        mentionsMe ? "bg-mention shadow-[inset_2px_0_var(--color-copper)] hover:bg-mention" : ""
      } ${highlighted ? "bg-copper/15 hover:bg-copper/15" : ""}`}
    >
      {message.replyTo && (
        <ReplyQuote
          quote={message.replyTo}
          users={users}
          channels={channels}
          onOpen={showOriginal}
        />
      )}
      <div className="flex gap-4">
        <div className="relative w-10 shrink-0 pt-0.5">
          {!compact && (
            <Tooltip label={profileLabel}>
              <button
                aria-label={profileLabel}
                onClick={() => onOpenProfile?.(message.userId)}
                className="rounded-full transition-opacity hover:opacity-80"
              >
                <Avatar user={author} size={40} />
              </button>
            </Tooltip>
          )}
          {compact && (
            // Out of the flow and on one line, so showing it cannot make the
            // row taller. A time that wrapped to two lines here grew the row
            // under a resting pointer, and the timeline then lost its place
            // at the bottom when a side panel opened.
            <time
              dateTime={new Date(message.createdAt).toISOString()}
              title={formatFull(message.createdAt)}
              className="absolute right-0 top-0.5 hidden select-none whitespace-nowrap pt-[3px] text-[11px] text-ink-faint group-hover:block"
            >
              {formatTime(message.createdAt)}
            </time>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {(message.pinned || isSaved) && (
            <div className="mb-0.5 flex items-center gap-3 text-[12px] text-ink-faint">
              {message.pinned && (
                <span className="flex items-center gap-1">
                  <Icon name="pin" size={12} />
                  Pinned to this channel
                </span>
              )}
              {isSaved && (
                <span className="flex items-center gap-1">
                  <Icon name="bookmark" size={12} />
                  Saved for later
                </span>
              )}
            </div>
          )}
          {!compact && (
            <div className="flex items-baseline gap-2">
              <button
                onClick={() => onOpenProfile?.(message.userId)}
                className="text-[length:calc(16px*var(--text-scale))] font-medium leading-snug hover:underline"
              >
                {author?.displayName ?? "unknown"}
              </button>
              {author?.role === "guest" && <GuestTag />}
              {author?.remote && <WorkspaceTag workspace={author.remote.workspace} />}
              {author?.statusEmoji && (
                <span title={author.statusText} className="text-[13px]">
                  {author.statusEmoji}
                </span>
              )}
              <time
                dateTime={new Date(message.createdAt).toISOString()}
                title={formatFull(message.createdAt)}
                className="text-[12px] text-ink-faint"
              >
                {formatTime(message.createdAt)}
              </time>
            </div>
          )}
          {editing ? (
            <ErrorBoundary
              fallback={
                <p role="alert" className="mt-1 text-sm text-ink-dim">
                  The editor could not load. Reload the app to try again.{" "}
                  <button
                    className="font-medium text-ink underline"
                    onClick={() => setEditing(false)}
                  >
                    Cancel
                  </button>
                </p>
              }
            >
              <Suspense
                fallback={
                  <p role="status" className="mt-1 text-sm text-ink-faint">
                    Opening the editor…
                  </p>
                }
              >
                <MessageEditor message={message} onClose={closeEditor} />
              </Suspense>
            </ErrorBoundary>
          ) : message.poll ? (
            <PollCard
              message={message}
              users={users}
              channels={channels}
              onChannelClick={onChannelClick}
            />
          ) : message.call ? (
            <Suspense fallback={null}>
              <CallNote message={message} />
            </Suspense>
          ) : (
            message.text && (
              <div
                className={`message-text text-[length:calc(16px*var(--text-scale))] leading-[1.375] text-ink/90 ${
                  onlyEmoji(message.text, customEmoji) ? "message-jumbo" : ""
                }`}
              >
                <Mrkdwn
                  text={translation?.kind === "done" ? translation.text : message.text}
                  users={users}
                  channels={channels}
                  selfId={selfId}
                  onChannelClick={onChannelClick}
                  codeColours
                />
                {message.editedAt && (
                  <span
                    className="ml-1.5 text-[11px] text-ink-faint"
                    title={`Edited ${formatFull(message.editedAt)}`}
                  >
                    (edited)
                  </span>
                )}
              </div>
            )
          )}
          {translation && !editing && (
            // Outside the words, so Copy text copies only what is shown above.
            <p
              role={translation.kind === "done" ? undefined : "status"}
              className={`mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] ${
                translation.kind === "failed" ? "text-alert" : "text-ink-faint"
              }`}
            >
              <Icon name="translate" size={12} />
              {translation.kind === "asking"
                ? "Translating…"
                : translation.kind === "failed"
                  ? translation.problem
                  : "Translated by the workspace's AI."}
              <button
                type="button"
                className="font-medium text-ink-dim underline-offset-2 hover:text-ink hover:underline"
                onClick={() => untranslate(message.id)}
              >
                Show original
              </button>
            </p>
          )}
          {message.gif && <GifSlot gif={message.gif} messageId={message.id} />}
          {/* An edit changes only the words, so the files and a forwarded
              message stay in view under the editor. */}
          <MessageAttachments
            files={message.files}
            onOpenImage={(f, gallery) => onOpenImage?.(f, gallery)}
          />
          {!editing && (
            <>
              <LinkPreviews message={message} canRemove={!!selfId && message.userId === selfId} />
              <LinkedMessages
                message={message}
                onOpenImage={onOpenImage}
                onChannelClick={onChannelClick}
              />
            </>
          )}
          {message.forwardedFrom && (
            <ForwardSlot
              forward={message.forwardedFrom}
              users={users}
              channels={channels}
              selfId={selfId}
              onOpenImage={onOpenImage}
              onChannelClick={onChannelClick}
            />
          )}
          {!editing && (
            <>
              <MessageActions message={message} />
              {deleteError && (
                <p role="alert" className="mt-2 text-xs text-alert">
                  {deleteError}
                </p>
              )}
            </>
          )}

          {message.reactions.length > 0 && (
            <div role="group" aria-label="Reactions" className="mt-1.5 flex flex-wrap gap-1">
              {message.reactions.map((g) => {
                const reacted = selfId ? g.userIds.includes(selfId) : false;
                // "you" last, as people say it, and never your own name.
                const others = g.userIds
                  .filter((id) => id !== selfId)
                  .map((id) => users[id]?.displayName ?? "someone");
                const names = new Intl.ListFormat(undefined, { type: "conjunction" }).format(
                  reacted ? [...others, "you"] : others,
                );
                const count = g.userIds.length;
                return (
                  <ReactionChip
                    key={g.emoji}
                    emoji={g.emoji}
                    count={count}
                    reacted={reacted}
                    fresh={!firstReactions.has(g.emoji)}
                    title={names}
                    aria-label={`${g.emoji} ${count} ${count === 1 ? "reaction" : "reactions"}, from ${names}`}
                    onClick={() => react(g.emoji)}
                  />
                );
              })}
            </div>
          )}

          {!inThread && message.threadRootId && (
            <button
              onClick={() => onOpenThread?.(message.threadRootId!)}
              className="mt-1 inline-flex items-center gap-1.5 rounded-md text-left text-[12px] text-ink-faint transition-colors hover:text-ink"
            >
              <Icon name="thread" size={13} />
              <span>
                Also sent to the channel from a thread ·{" "}
                <span className="font-medium text-ink-dim">View thread</span>
              </span>
            </button>
          )}

          {!inThread && message.replyCount > 0 && (
            <button
              onClick={() => onOpenThread?.(message.id)}
              aria-label={
                threadMuted
                  ? `${message.replyCount} ${message.replyCount === 1 ? "reply" : "replies"}, muted`
                  : undefined
              }
              className="-ml-1.5 mt-1 flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] font-medium text-copper transition-colors hover:bg-ink/[0.04]"
            >
              <Icon name="thread" size={14} />
              {message.replyCount} {message.replyCount === 1 ? "reply" : "replies"}
              {threadMuted && <Icon name="bellOff" size={12} className="text-ink-faint" />}
              <Icon name="arrow" size={12} className="text-ink-faint" />
            </button>
          )}
        </div>
      </div>

      {!editing && (reached || away) && (
        <div
          className={`message-toolbar surface-float absolute -top-4 right-4 z-10 max-w-[calc(100%-32px)] items-center gap-px overflow-x-auto rounded-lg p-0.5 ${
            moreOpen ? "flex" : "hidden group-hover:flex group-focus-within:flex"
          }`}
        >
          {QUICK_REACTIONS.map((e) => (
            <ToolbarButton
              key={e}
              label={e}
              title={`React with ${e}`}
              pressed={reactedWith(e)}
              onClick={() => react(e)}
            />
          ))}
          {TOOLBAR.map(messageAction)
            .filter((a) => a.available(actions))
            .map((a, i) => (
              <Fragment key={a.id}>
                <ToolbarButton
                  label={<Icon name={actionIcon(a, actions)} size={18} strokeWidth={2} />}
                  title={a.title ?? actionLabel(a, actions)}
                  keys={a.key}
                  active={a.id === "save" && isSaved}
                  onClick={(event) => a.run(actions, event.shiftKey)}
                />
                {/* The reactions, then a line, then the rest. */}
                {i === 0 && (
                  <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-edge" />
                )}
              </Fragment>
            ))}
          <Menu
            label="More actions"
            triggerLabel="More actions"
            triggerContent={<Icon name="dots" size={18} strokeWidth={2} />}
            tooltip="More actions"
            items={moreItems(actions)}
            // Wide enough that "Mark unread from this message" stays whole on one
            // line with its U keycap beside it (272 cut it to "…this me…").
            width={300}
            onOpenChange={(open) => {
              setMoreOpen(open);
              // Kept while the menu takes the pointer and focus away, and for
              // focus to come back to when it closes.
              if (open) setReached(true);
            }}
            triggerClassName="icon-live flex size-7 items-center justify-center rounded-md text-ink-dim transition-colors hover:bg-ink/[0.08] hover:text-ink"
          />
        </div>
      )}
      {/* A touchscreen has no hover to raise the toolbar, so each message
          offers the same actions, with their names, in a menu of its own. */}
      {!editing && (
        <div className="message-more absolute right-1 top-0.5">
          <Menu
            label={`Actions for message from ${author?.displayName ?? "unknown"}`}
            items={touchItems(actions)}
            open={touchMenu}
            onOpenChange={setTouchMenu}
            sheet
            header={(close) => (
              <div className="flex items-center justify-between">
                {SHEET_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`React with ${emoji}`}
                    aria-pressed={reactedWith(emoji)}
                    onClick={() => {
                      close();
                      react(emoji);
                    }}
                    className="flex size-11 items-center justify-center rounded-full text-2xl transition-transform active:scale-90"
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  aria-label="Add a reaction"
                  onClick={() => {
                    close();
                    setPicking(true);
                  }}
                  className="flex size-11 items-center justify-center rounded-full bg-ink/[0.06] text-ink-dim"
                >
                  <Icon name="smile" size={20} />
                </button>
              </div>
            )}
            triggerClassName="flex size-9 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
          />
        </div>
      )}
      {picking && (
        <ErrorBoundary
          fallback={
            <Dialog title="Add a reaction" onClose={() => setPicking(false)}>
              <p role="alert" className="text-sm text-ink-dim">
                The emoji picker could not load. Reload the app to try again.
              </p>
            </Dialog>
          }
        >
          <Suspense fallback={null}>
            <ReactionPicker anchor={row} onPick={react} onClose={() => setPicking(false)} />
          </Suspense>
        </ErrorBoundary>
      )}
      {reminding && (
        <ErrorBoundary
          fallback={
            <Dialog title="Remind me" onClose={() => setReminding(false)}>
              <p role="alert" className="text-sm text-ink-dim">
                Reminders could not load. Reload the app to try again.
              </p>
            </Dialog>
          }
        >
          <Suspense fallback={null}>
            <TimePopover
              label="Remind me"
              presets={reminderPresets()}
              submitLabel={(at) =>
                at ? `Remind me ${formatReminderTime(at.getTime())}` : "Set reminder"
              }
              anchor={row}
              onClose={() => setReminding(false)}
              onPick={remind}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {reporting && (
        <LazyDialog loading="Loading Report message" onClose={() => setReporting(false)}>
          <ReportMessageDialog message={message} onClose={() => setReporting(false)} />
        </LazyDialog>
      )}
    </div>
  );
});

/**
 * One reaction under a message. A new one pops in, its count rolls when it
 * changes, and the emoji gives under your press when you add yours.
 */
function ReactionChip({
  emoji,
  count,
  reacted,
  fresh,
  ...button
}: {
  emoji: string;
  count: number;
  reacted: boolean;
  /** Came after the message was drawn. */
  fresh: boolean;
} & ComponentProps<"button">) {
  const pressed = useChanges(reacted);
  const custom = useCustomEmoji();
  // A reaction of the form :name: shows that emoji's picture while it exists (J12).
  const known = customEmojiFor(custom, emoji);
  return (
    <button
      {...button}
      type="button"
      aria-pressed={reacted}
      className={`flex h-6 items-center gap-1.5 rounded-lg border px-1.5 text-[15px] transition-[color,background-color,border-color,scale] active:scale-95 ${
        reacted
          ? "border-copper/60 bg-copper/15"
          : "border-transparent bg-lifted hover:border-ink-faint/40"
      } ${fresh ? "animate-badge-in" : ""}`}
    >
      <span key={pressed} className={reacted && pressed ? "inline-block animate-press" : undefined}>
        {known ? <CustomEmojiImage emoji={known} /> : emoji}
      </span>
      <CountBadge
        count={count}
        className={`tabular text-[12px] font-medium ${reacted ? "text-copper" : "text-ink-dim"}`}
      />
    </button>
  );
}

function ToolbarButton(props: {
  label: ReactNode;
  title?: string;
  /** The key that does the same while the message has focus. */
  keys?: string;
  active?: boolean;
  /** For a toggle, whether it is on, as the reaction it adds already being yours. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: (event: React.MouseEvent) => void;
}) {
  const button = (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.title}
      aria-pressed={props.pressed}
      // One colour or the other: of two text colours on one element, the stylesheet's order picks.
      className={`icon-live flex size-7 items-center justify-center rounded-md text-[15px] transition-colors hover:bg-ink/[0.08] disabled:opacity-40 ${
        props.active ? "text-copper" : "text-ink-dim hover:text-ink"
      }`}
    >
      {props.label}
    </button>
  );
  return props.title ? (
    <Tooltip label={props.title} keys={props.keys}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}

/**
 * The buttons an app attached to a message. A link button is an ordinary
 * anchor; everything else calls the app back and waits, because the answer
 * usually rewrites the very message the button sits on.
 */
function MessageActions({ message }: { message: Message }) {
  const client = useClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (message.actions.length === 0) return null;

  // An app's primary is drawn as the app's own primary is. Danger stays quiet
  // until pointed at: a message is not where anything is confirmed.
  const styles: Record<string, string> = {
    primary: "border-copper bg-copper text-ground hover:border-copper-deep hover:bg-copper-deep",
    danger: "border-edge text-alert hover:border-alert/60",
    default: "border-edge text-ink-dim hover:border-ink-faint hover:text-ink",
  };

  async function press(actionId: string) {
    setError(null);
    setPending(actionId);
    const answer = await client.runMessageAction(message.id, actionId);
    setPending(null);
    if (answer instanceof ApiError || !answer.ok) setError("That did not go through. Try again.");
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {message.actions.map((action) =>
        action.url ? (
          <a
            key={action.actionId}
            href={action.url}
            target="_blank"
            rel="noreferrer noopener"
            className={`rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors ${styles.default}`}
          >
            {action.text}
          </a>
        ) : (
          <button
            key={action.actionId}
            disabled={pending !== null}
            onClick={() => void press(action.actionId)}
            className={`rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors disabled:opacity-50 ${
              styles[action.style] ?? styles.default
            }`}
          >
            {pending === action.actionId ? "…" : action.text}
          </button>
        ),
      )}
      {error && (
        <span role="alert" className="text-[12px] text-alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** Says a guest wrote it: somebody who joined with a name alone, for a day. */
/** Someone from the other workspace of a shared channel (K32), by that workspace's name. */
function WorkspaceTag({ workspace }: { workspace: string }) {
  return (
    <span
      title={`From ${workspace}, which shares this channel`}
      className="max-w-[12rem] truncate rounded border border-edge px-1 text-[11px] font-medium text-ink-faint"
    >
      <bdi>{workspace}</bdi>
    </span>
  );
}

function GuestTag() {
  return (
    <span
      title="Joined as a guest"
      className="rounded border border-edge px-1 text-[11px] font-medium text-ink-faint"
    >
      Guest
    </span>
  );
}
