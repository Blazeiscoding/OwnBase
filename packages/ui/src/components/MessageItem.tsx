import { memo, Suspense, useContext, useMemo, useRef, useState } from "react";
import {
  canDeleteMessage,
  editRefusal,
  namesUser,
  type FileMeta,
  type ID,
  type Message,
} from "@ownbase/protocol";
import {
  ApiError,
  draftKey,
  forwardSource,
  groupIdsOf,
  selfMayChangePins,
} from "@ownbase/client-core";
import { OpenMessageContext, useClient, useWorkspace, useWorkspaceParts } from "../context.js";
import { onlyEmoji } from "../lib/emoji.js";
import { formatFull, formatTime } from "../lib/format.js";
import { useMessageReferences } from "../lib/messageReferences.js";
import { startReply } from "../lib/replyTarget.js";
import { nearestComposer, refocusComposer, useEditRequest } from "../lib/editRequest.js";
import { useLongPress } from "../lib/useLongPress.js";
import { useFocusAfterRender } from "../lib/keys.js";
import { showOriginal as untranslate, useTranslation } from "../lib/ai.js";
import { Avatar } from "./Avatar.js";
import { MessageAttachments } from "./Attachments.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import { keyAction, touchItems, type MessageActionContext } from "../lib/messageActions.js";
import { ReplyQuote } from "./ReplyQuote.js";
import { ForwardSlot } from "./ForwardSlot.js";
import { useForward } from "./ForwardHost.js";
import { LinkPreviews } from "./LinkPreviews.js";
import { GifSlot, LazyCallNote, messageParts } from "./GifSlot.js";
import { LinkedMessages } from "./LinkedMessages.js";
import { PollCard } from "./Polls.js";
import { LazyDialog, lazyView } from "./LazyView.js";
import { AddReaction } from "./AddReaction.js";
import { EditorSlot } from "./EditorSlot.js";
import { MessageReactions } from "./MessageReactions.js";
import { ReminderTimes, useMessageReminder } from "./MessageReminder.js";
import { MessageToolbar, useMessageToolbar } from "./MessageToolbar.js";
import { SheetReactions } from "./SheetReactions.js";
import { TranslationNote } from "./TranslationNote.js";
import { useCopyMessage } from "./useCopyMessage.js";
import { useMessageDeletion } from "./useMessageDeletion.js";
import { useMessageToggles } from "./useMessageToggles.js";
import { Tooltip } from "./Tooltip.js";
import { useToast } from "./Toast.js";

// Reporting a message is rare (E12), so its dialog loads on first use.
const ReportMessageDialog = lazyView(() =>
  import("./ReportMessageDialog.js").then((module) => ({ default: module.ReportMessageDialog })),
);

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
  const [CallNote] = useState(() => messageParts.loaded()?.CallNote ?? LazyCallNote);
  const client = useClient();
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
    mayPin: selfMayChangePins(s, message.channelId),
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
  const reminding = useMessageReminder(message.id);
  const [reporting, setReporting] = useState(false);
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
  const deletion = useMessageDeletion(message.id, row);
  const toggles = useMessageToggles(message, isSaved, threadMuted);
  const toolbar = useMessageToolbar(
    picking || reminding.open || reporting || deletion.deleting || forwarding?.rowId === message.id,
  );
  const copies = useCopyMessage(message, row);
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

  /** Whether this person's own reaction is already `emoji`, which choosing it again takes back. */
  const reacted = (emoji: string) =>
    !!selfId && message.reactions.some((g) => g.emoji === emoji && g.userIds.includes(selfId));
  function markUnread() {
    // Inside a thread this is the thread's own unread state, and the root
    // shown at the top of the panel is itself the thread.
    if (inThread)
      client.readMarks.markThreadUnread(message.threadRootId ?? message.id, message.seq);
    else client.readMarks.markUnread(message.channelId, message.seq);
    // The row in the sidebar does not show it for the open conversation, so say so.
    toast({ message: "Marked unread from here.", kind: "success" });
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
    deleting: deletion.deleting,
    canTranslate: translates && !mine && !!message.text.trim() && !message.call && !message.poll,
    translated: !!translation,
    reply,
    openThread: () => onOpenThread?.(message.id),
    pickReaction: () => setPicking(true),
    ...copies,
    // What the dialog passes on, as it was when Forward was chosen.
    forward: () => forwarded && forwarding?.open(message.id, forwarded),
    ...toggles,
    remind: () => reminding.setOpen(true),
    finishReminder: reminding.finish,
    markUnread,
    edit: () => setEditing(true),
    report: () => setReporting(true),
    delete: () => void deletion.ask(),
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
      {...toolbar.rowProps}
      className={`message-row group relative py-0.5 pl-4 pr-12 transition-colors duration-75 hover:bg-ink/[0.03] ${
        compact ? "" : "mt-4"
      } ${toolbar.moreOpen ? "bg-ink/[0.03]" : ""} ${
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
            <EditorSlot
              message={message}
              onClose={closeEditor}
              onCancel={() => setEditing(false)}
            />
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
            <TranslationNote messageId={message.id} translation={translation} />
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
              {deletion.error && (
                <p role="alert" className="mt-2 text-xs text-alert">
                  {deletion.error}
                </p>
              )}
            </>
          )}

          {message.reactions.length > 0 && (
            <MessageReactions
              reactions={message.reactions}
              first={firstReactions}
              users={users}
              selfId={selfId}
              onReact={toggles.react}
            />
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

      {!editing && toolbar.drawn && (
        <MessageToolbar
          actions={actions}
          reacted={reacted}
          onReact={toggles.react}
          moreOpen={toolbar.moreOpen}
          onMore={toolbar.onMore}
        />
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
              <SheetReactions
                close={close}
                reacted={reacted}
                onReact={toggles.react}
                onMore={actions.pickReaction}
              />
            )}
            triggerClassName="flex size-9 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink"
          />
        </div>
      )}
      {picking && (
        <AddReaction anchor={row} onPick={toggles.react} onClose={() => setPicking(false)} />
      )}
      {reminding.open && (
        <ReminderTimes
          anchor={row}
          onPick={reminding.set}
          onClose={() => reminding.setOpen(false)}
        />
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

/** Says a guest wrote it: somebody who joined with a name alone, for a day. */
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
