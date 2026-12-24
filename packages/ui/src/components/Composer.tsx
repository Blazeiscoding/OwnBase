import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  broadcastsIn,
  isRoom,
  mayPostGif,
  mayPostPoll,
  MESSAGE_TEXT_MAX,
  offeredCommands,
  parseCommand,
  type GifChoice,
  type ID,
  type InAppCommandName,
  type RepeatRule,
} from "@ownbase/protocol";
import {
  OUTBOX_LIMIT,
  draftKey as draftKeyOf,
  quoteOf,
  selfMayNotifyChannel,
  selfMayPostIn,
  threadReplies,
  timelineMessages,
} from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { formatCount } from "../lib/format.js";
import { useComposerPreferences } from "../lib/composerPreferences.js";
import { cancelReply } from "../lib/replyTarget.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { Tooltip } from "./Tooltip.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { MentionTags } from "./MentionTags.js";
import { insideCodeBlock, isImeKey, linkOverSelection, pasteRich } from "../lib/textInput.js";
import { lastEditable, requestEdit } from "../lib/editRequest.js";
import { shortcutLabel } from "../lib/shortcuts.js";
import { useMentionField } from "../lib/useMentionField.js";
import { useListbox } from "../lib/useListbox.js";
import { SuggestionList, useSuggestions } from "./Suggestions.js";
import { markdownLinks } from "../lib/markdownLinks.js";
import { useToast } from "./Toast.js";
import { preloadable } from "../lib/preloadable.js";
import type { CommandOutcome } from "../lib/appCommands.js";
import { useDraftSync } from "../lib/useDraftSync.js";
import { useFileDrop } from "../lib/useFileDrop.js";
import { useScheduledSend } from "../lib/useScheduledSend.js";
import { ConnectionNotice } from "./ConnectionNotice.js";
import { DropArea } from "./DropArea.js";
import { FormattingToolbar, useFormatting } from "./FormattingToolbar.js";
import { ReplyBar, useReply } from "./ReplyBar.js";
import { SendLaterButton, SendLaterNotices, SendLaterPicker } from "./SendLater.js";
import { pastedFiles, StagedFiles, useStagedFiles } from "./StagedFiles.js";

// Making a poll (E6) is now and then, so its window loads on first use.
const GifCommand = lazy(() =>
  import("./GifCommand.js").then((module) => ({ default: module.GifCommand })),
);
const PollDialog = lazy(() =>
  import("./PollDialog.js").then((module) => ({ default: module.PollDialog })),
);
// Slowmode and time outs (K24), with the other stand-ins for the composer.
const Limits = lazy(() =>
  import("./Blocking.js").then((module) => ({ default: module.ComposerLimits })),
);

const OUTBOX_FULL = `${OUTBOX_LIMIT} messages are already waiting to send. You can send this one once they go out, or after you discard some.`;

// The voice message button (K20), fetched as the workspace opens.
const voiceButton = preloadable(() => import("./VoiceMessage.js"));
const LazyVoiceButton = lazy(() =>
  voiceButton.load().then((module) => ({ default: module.VoiceButton })),
);
// And running a command the app answers itself, with the check one asks for
// before it acts; fetched as the workspace opens.
const appCommands = preloadable(() =>
  Promise.all([import("../lib/appCommands.js"), import("./CommandCheck.js")]).then(
    ([commands, check]) => ({ runAppCommand: commands.runAppCommand, ...check }),
  ),
);

interface Props {
  channelId: ID;
  threadRootId?: ID;
  placeholder: string;
  autoFocus?: boolean;
  /** After /leave: somewhere else to be, as leaving from channel details goes. */
  onLeft?: () => void;
}

/** Why a send that would notify the whole room is not sent; the words stay in the box. */
const NOTIFY_REFUSAL =
  "Only owners and admins can notify the whole channel here. Remove @channel or @here to send this.";

/** Enter follows the device preference; @ opens mention autocomplete. */
export function Composer({ channelId, threadRootId, placeholder, autoFocus, onLeft }: Props) {
  const client = useClient();
  const { enterSends } = useComposerPreferences();
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const commands = useWorkspace((s) => s.commands);
  const selfId = useWorkspace((s) => s.self?.id);
  const workspaceId = useWorkspace((s) => s.workspaceId);
  const channelType = useWorkspace((s) => s.channels[channelId]?.type);
  const archived = useWorkspace((s) => s.channels[channelId]?.archived ?? false);
  const room = isRoom(channelType);
  /** Whether @channel and @here may go from here (K23). */
  const mayNotify = useWorkspace(selfMayNotifyChannel);
  /** In an announcement channel only its managers send a reply to the channel too (K23). */
  const mayPostInChannel = useWorkspace((s) => selfMayPostIn(s, channelId));
  // A guest writes, but does not upload, schedule or run an app's commands.
  const role = useWorkspace((s) => s.self?.role);
  const guest = role === "guest";
  /** Shared with another workspace now (K32), whose people would see only a poll's words. */
  const shared = useWorkspace((s) => {
    const sharing = s.channels[channelId]?.sharing;
    return !!sharing && !sharing.ended;
  });
  /** The question the poll window opens with; null while it is closed. */
  const [pollQuestion, setPollQuestion] = useState<string | null>(null);
  /** What /gif looks for (K21); null while it shows nothing. */
  const [gifWords, setGifWords] = useState<string | null>(null);
  const draftKey = draftKeyOf(channelId, threadRootId);
  const replyTarget = useReply(draftKey);
  /** Whose request for which composer the device is asked for: it is kept per account. */
  const scheduleScope = selfId ? `${workspaceId ?? ""} ${selfId} ${draftKey}` : null;
  const draft = useDraftSync(draftKey, scheduleScope);
  const { text } = draft;
  const staged = useStagedFiles(draftKey, scheduleScope, guest);
  const attached = staged.files;
  /** Why the last send was not taken, while the draft waits in the box. */
  const [sendRefusal, setSendRefusal] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  /** Replies only: also show this one in the channel's own timeline. */
  const [alsoToChannel, setAlsoToChannel] = useState(false);
  const later = useScheduledSend({
    channelId,
    threadRootId,
    draftKey,
    scope: scheduleScope,
    setText: draft.setText,
    onScheduled: (request) => {
      if (draft.typed.current.text.trim() === request.text) draft.clear(draftKey);
      staged.clear();
      // As after sending: a deliberate choice per reply, not a mode.
      setAlsoToChannel(false);
    },
  });
  const { schedules, blocksSend: recoveryBlocksSend } = later;
  const scheduleButton = useRef<HTMLButtonElement>(null);
  const limited = useWorkspace((s) => !!s.timeout || !!s.channels[channelId]?.slowmodeSeconds);
  /** Slowmode's, once fetched: whether the next message waits, saying how long if so. */
  const slowHold = useRef<() => boolean>(null);
  /** A time out stands in for the composer here; said by Limits once fetched. */
  const [timedOut, setTimedOut] = useState(false);
  /** A command that says what it will do before it does it (/remind), for the words it was asked with. */
  const [commandCheck, setCommandCheck] = useState<
    | (Extract<CommandOutcome, { ok: "ask" }> & {
        name: InAppCommandName;
        key: string;
        text: string;
      })
    | null
  >(null);
  /**
   * A send whose words this box keeps until the device has them (GL-02):
   * its draft key, so a send from another conversation is never cleared here.
   */
  const [saving, setSaving] = useState<{ draftKey: string; nonce: string } | null>(null);
  /**
   * This box's words wait for the device, so typing is refused. Not by making
   * the box read only: a phone drops its keyboard from a read-only box, and it
   * stays down once the box takes typing again.
   */
  const held = saving?.draftKey === draftKey;
  const box = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  /** The conversation this box writes to now, for a send that settles later. */
  const currentDraftKey = useRef(draftKey);
  currentDraftKey.current = draftKey;
  const toast = useToast();
  /** A command the app runs, still running: Enter again waits for it. */
  const runningCommand = useRef(false);

  // Declared further down; read when the conversation changes, not a reason to reset.
  const closeSuggestions = useEffectEvent(() => suggestions.close());
  // A new conversation starts with nothing said, no preview and no suggestions.
  useEffect(() => {
    setSendRefusal(null);
    setPreview(false);
    closeSuggestions();
  }, [client, draftKey, scheduleScope]);

  /** Attaches files, unless the box is busy with a scheduled send. */
  function addFiles(files: FileList | File[] | null, note?: string) {
    if (!files || later.locked() || recoveryBlocksSend) return;
    staged.add(files, note);
  }

  // Files dropped anywhere on the conversation, or on the thread, come here,
  // not only those that hit this box.
  const { dragging, dropArea } = useFileDrop(shell, (files) => {
    if (!archived) addFiles(files);
  });

  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.style.height = "auto";
    box.current.style.height = `${Math.min(box.current.scrollHeight, 220)}px`;
  }, [text]);

  // The box shows mentions as names; `text` keeps them as ids, as sent.
  const field = useMentionField(text, box, draft.edit, users, channels);
  const suggestions = useSuggestions({
    field,
    box,
    apply: (next, caret) => rewrite(next, caret),
    room,
  });

  /** Rewrites the draft, selecting `start..end` of the new text. */
  function rewrite(next: string, start?: number, end = start) {
    if (later.locked() || recoveryBlocksSend || held) return;
    suggestions.close();
    field.edit(next, start, end);
  }

  const formatting = useFormatting(text, box, field, rewrite);
  const [voiceSlot, setVoiceSlot] = useState<HTMLDivElement | null>(null);
  // A voice message goes on its own, as a reply or in the thread like any send.
  // A voice message, or a GIF (K21), goes on its own, leaving whatever is in the box.
  function sendAlone(file: File | null, gif?: GifChoice) {
    if (archived || recoveryBlocksSend) return false;
    const refused = `Could not send this ${gif ? "GIF" : "voice message"}. Try again.`;
    if (!dispatch("", file ? [file] : [], refused, true, gif)) return false;
    sent();
    return true;
  }
  const sendGif = (gif: GifChoice) => sendAlone(null, gif);
  /**
   * What every send shares: slowmode's wait, then off as a reply when there
   * is one, or a refusal said in the box. The answer, unless refused.
   */
  function dispatch(words: string, files: File[], refused: string, held = true, gif?: GifChoice) {
    if (held && slowHold.current?.()) return null;
    const answer = client.send(channelId, words, {
      threadRootId,
      files,
      gif,
      alsoSendToChannel: alsoToChannel,
      ...(replyTarget ? { replyTo: quoteOf(replyTarget.message, replyTarget.ping) } : {}),
    });
    if (answer.kind !== "refused") return answer;
    setSendRefusal(answer.reason === "outbox_full" ? OUTBOX_FULL : refused);
    return null;
  }
  function sent() {
    setSendRefusal(null);
    // A deliberate choice per reply, not a mode to get stuck in.
    setAlsoToChannel(false);
    cancelReply(client, draftKey);
  }
  const VoiceButton = voiceButton.loaded()?.VoiceButton ?? LazyVoiceButton;
  const CommandCheck = appCommands.loaded()?.CommandCheck;

  function insertEmoji(emoji: string) {
    const next = field.replaceSelection(emoji);
    rewrite(next.stored, next.caret);
  }

  // The box is disabled until its saved scheduling state has loaded, and a
  // disabled box refuses focus. Signing in, or opening a thread, used to leave
  // focus nowhere or on the button pressed. So a refused request waits, holding
  // what had focus then, and is granted once the box can take it, unless
  // somebody has moved on meanwhile.
  const focusWanted = useRef<Element | null | undefined>(undefined);
  useEffect(() => {
    if (!autoFocus) return;
    const before = document.activeElement;
    box.current?.focus();
    focusWanted.current = document.activeElement === box.current ? undefined : before;
  }, [autoFocus, channelId, threadRootId]);

  // Choosing Reply, even again on the same message, brings the box to hand.
  const replyAsked = replyTarget ? `${replyTarget.message.id}:${replyTarget.asked}` : null;
  useEffect(() => {
    if (replyAsked) box.current?.focus();
  }, [replyAsked]);

  const blocked = archived || recoveryBlocksSend;
  useEffect(() => {
    if (blocked || focusWanted.current === undefined) return;
    const before = focusWanted.current;
    focusWanted.current = undefined;
    const now = document.activeElement;
    if (!now || now === document.body || now === before) box.current?.focus();
  }, [blocked]);

  /**
   * Commands are offered only while the first word is still being typed —
   * once there is an argument the list would just be in the way.
   */
  const commandCandidates = useMemo(() => {
    const m = /^\/([a-zA-Z0-9_-]*)$/.exec(text);
    if (!m || guest) return [];
    const q = m[1]!.toLowerCase();
    return offeredCommands(commands, room).filter((c) => c.command.startsWith(q));
  }, [text, commands, guest, room]);
  const commandList = useListbox(commandCandidates.length);
  function insertCommand(command: string) {
    const next = `/${command} `;
    rewrite(next, next.length);
  }

  const chooseCommand = commandList.choose;
  useEffect(() => chooseCommand(0), [commandCandidates.length, chooseCommand]);

  function send() {
    // Only this conversation's send waiting to be kept holds this one back.
    if (archived || later.locked() || recoveryBlocksSend || held) return;
    const trimmed = text.trim();
    if ((!trimmed && attached.length === 0) || text.length > MESSAGE_TEXT_MAX) return;
    if (runningCommand.current) return;
    if (room && !mayNotify && broadcastsIn(trimmed).size > 0) return setSendRefusal(NOTIFY_REFUSAL);
    // "[words](address)", as Discord and Markdown write a link, goes as Mrkdwn's own.
    // Slowmode keeps it in the box, never sent by itself once the wait is over.
    // Refused, nothing was taken, so the words stay here rather than only in memory.
    const answer = dispatch(
      markdownLinks(trimmed),
      attached,
      "Could not send this message. Your text is still here. Try again.",
      !parseCommand(trimmed),
    );
    if (!answer) return;
    if (answer.kind === "in_app") return runInApp(answer.name, answer.args);
    sent();
    suggestions.close();
    staged.clear();
    staged.setNote(null);
    // The words stay here, and in the saved draft, until the device keeps the
    // send itself: until then a closed window would lose them (GL-02).
    if (answer.kind !== "queued" || !answer.kept) return clearSent(draftKey);
    const { kept } = answer;
    const sending = { draftKey, nonce: answer.nonce };
    setSaving(sending);
    void kept.then((outcome) => {
      setSaving((now) => (now?.nonce === sending.nonce ? null : now));
      if (sending.draftKey !== currentDraftKey.current) {
        // The conversation changed meanwhile: its draft still goes with the send.
        if (client.state.drafts[sending.draftKey]?.trim() === trimmed)
          client.setDraft(sending.draftKey, "");
        return;
      }
      clearSent(sending.draftKey);
      if (outcome === "unsaved")
        setSendRefusal(
          "Your message is sending, but this device could not save a copy. Keep this window open until it has sent.",
        );
    });
  }

  /** A command the app runs itself (U4); /poll opens the poll window, its words the question. */
  function runInApp(name: InAppCommandName, args: string) {
    if (name === "poll" ? !mayPostPoll(role) : guest) {
      setSendRefusal(
        name === "poll"
          ? "Guests cannot make polls. Create an account to make one."
          : `Guests cannot use /${name}. Create an account to use it.`,
      );
      return;
    }
    if (name === "poll" && shared) {
      setSendRefusal("Polls aren't available in channels shared with another workspace yet.");
      return;
    }
    setSendRefusal(null);
    if (name === "poll") return setPollQuestion(args);
    if (name === "gif") return setGifWords(args);
    runningCommand.current = true;
    const key = draftKey;
    void finishCommand(
      name,
      key,
      appCommands
        .load()
        .then(({ runAppCommand }) => runAppCommand(name, args, { client, channelId, schedules })),
    );
  }

  function finishCommand(name: InAppCommandName, key: string, running: Promise<CommandOutcome>) {
    setCommandCheck(null);
    return running
      .catch((): CommandOutcome => ({
        ok: false,
        said: `/${name} could not start. Check your connection and try again.`,
      }))
      .then((outcome) => {
        if (outcome.ok === "ask") return setCommandCheck({ ...outcome, name, key, text });
        if (!outcome.ok) return setSendRefusal(outcome.said);
        toast({ message: outcome.said, kind: "success" });
        if (key === currentDraftKey.current) {
          suggestions.close();
          clearSent(key);
        } else client.setDraft(key, "");
        if (name === "leave") onLeft?.();
      })
      .finally(() => (runningCommand.current = false));
  }

  /** Empties the box after a send is taken, and the draft it came from. */
  function clearSent(key: string) {
    draft.clear(key);
    if (box.current) box.current.style.height = "auto";
  }

  function schedule(at: Date, repeat?: RepeatRule) {
    if (archived) return;
    void later.schedule(at, repeat, { text, files: attached, alsoToChannel });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Enter confirms an IME candidate; it must not send an unfinished message.
    if (isImeKey(e.nativeEvent)) return;
    field.onKeyDown(e);
    if (formatting.onKeyDown(e)) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "Enter") {
      e.preventDefault();
      send();
      return;
    }
    if (commandCandidates.length > 0) {
      if (commandList.move(e)) return;
      if (e.key === "Tab") {
        e.preventDefault();
        insertCommand(commandCandidates[commandList.active]!.command);
        return;
      }
      // Enter follows the send preference, rather than choosing a command.
    }
    if (suggestions.keyDown(e)) return;
    if (
      e.key === "ArrowUp" &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      e.currentTarget.value === "" &&
      attached.length === 0
    ) {
      // Up in an empty box edits your last message here, as in Slack.
      const s = client.store.getState();
      const items = threadRootId ? threadReplies(s, threadRootId) : timelineMessages(s, channelId);
      const mine = lastEditable(items, s.self?.id);
      if (mine) {
        e.preventDefault();
        requestEdit(mine.id);
        return;
      }
    }
    if (e.key === "Escape" && replyTarget) {
      // Before the panel behind it takes Escape to close.
      e.preventDefault();
      e.stopPropagation();
      cancelReply(client, draftKey);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && enterSends) {
      // A new line of the code, not half a code block sent; Ctrl/Cmd+Enter sends.
      if (insideCodeBlock(e.currentTarget.value, e.currentTarget.selectionStart)) return;
      e.preventDefault();
      send();
    }
  }

  /** Discord's round plus: the way to add anything to a message. */
  const plus = (
    <span className="flex size-6 items-center justify-center rounded-full bg-ink-dim text-lifted transition-colors group-hover/attach:bg-ink">
      <Icon name="plus" size={14} strokeWidth={2.6} />
    </span>
  );

  const composer = (
    <div ref={shell} className="composer-shell @container relative shrink-0 px-4 pb-5">
      {dropArea && (
        <DropArea area={dropArea} placeholder={placeholder} guest={guest} archived={archived} />
      )}
      <ConnectionNotice />
      {archived && (
        <p role="status" className="mb-3 rounded-lg border border-edge p-3 text-sm text-ink-dim">
          This channel is archived, so nobody can post or reply. Your draft is still here. A channel
          manager can reopen it in channel details.
        </p>
      )}
      {!later.busy && commandCandidates.length > 0 && (
        <ul
          {...commandList.listProps}
          aria-label="Commands"
          // Every command, scrolling past eight or so, so "/" shows what there is.
          className="surface-float absolute bottom-full left-5 right-5 z-10 mb-2 max-h-80 origin-bottom-left animate-menu-in overflow-y-auto rounded-xl p-1"
        >
          {commandCandidates.map((c, i) => (
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- an option of a combobox: the field keeps focus and takes the keys (aria-activedescendant)
            <li
              key={c.command}
              {...commandList.optionProps(i)}
              onClick={() => insertCommand(c.command)}
              className={`flex w-full cursor-pointer items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${
                i === commandList.active ? "bg-ink/[0.07]" : ""
              }`}
            >
              <span className="font-mono font-medium text-ink">/{c.command}</span>
              {c.usageHint && (
                <span className="font-mono text-xs text-ink-faint">{c.usageHint}</span>
              )}
              <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">{c.description}</span>
            </li>
          ))}
        </ul>
      )}
      {!later.busy && <SuggestionList suggestions={suggestions} />}
      {later.error && (
        <p role="alert" className="mb-2 text-sm text-ink-dim">
          {later.error}
        </p>
      )}
      {sendRefusal && (
        <p role="alert" className="mb-2 text-sm text-ink-dim">
          {sendRefusal}
        </p>
      )}
      {/* Gone once the words it was asked with change. */}
      {/* Asked for only once the app's commands have arrived, so it has too. */}
      {CommandCheck && commandCheck?.key === draftKey && commandCheck.text === text && (
        <CommandCheck
          name={commandCheck.name}
          said={commandCheck.said}
          onGo={() => {
            if (runningCommand.current) return;
            runningCommand.current = true;
            void finishCommand(commandCheck.name, commandCheck.key, commandCheck.go());
          }}
          onKeepEditing={() => {
            setCommandCheck(null);
            box.current?.focus();
          }}
        />
      )}
      <SendLaterNotices later={later} />
      {gifWords !== null && (
        <ErrorBoundary fallback={<span hidden />}>
          <Suspense fallback={null}>
            <GifCommand
              words={gifWords}
              send={sendGif}
              onClose={(sent) => {
                setGifWords(null);
                // The /gif that asked for it is done with.
                if (sent && parseCommand(text)?.name === "gif") clearSent(draftKey);
                box.current?.focus();
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <fieldset
        disabled={archived || later.busy || recoveryBlocksSend}
        className={`composer-box min-w-0 rounded-xl border bg-lifted transition-[border-color,box-shadow] duration-150 ${
          dragging ? "border-copper bg-copper/5" : "border-[var(--card-edge)]"
        }`}
      >
        {replyTarget && (
          <ReplyBar
            target={replyTarget}
            draftKey={draftKey}
            onCancelled={() => box.current?.focus()}
          />
        )}
        {preview && (
          <section
            aria-label="Message preview"
            className="bidi-text max-h-36 overflow-y-auto border-b border-edge px-4 py-3 text-sm"
          >
            {text.trim() ? (
              <Mrkdwn text={text} users={users} channels={channels} selfId={selfId} />
            ) : (
              <span className="text-ink-faint">Your formatted message will appear here.</span>
            )}
          </section>
        )}
        <StagedFiles staged={staged} />
        <div ref={setVoiceSlot} />
        <div className="relative">
          <MentionTags doc={field.doc} box={box} />
          <textarea
            dir="auto"
            ref={box}
            value={field.doc.shown}
            aria-readonly={held}
            aria-busy={held}
            rows={1}
            placeholder={dragging ? "Drop files to attach" : placeholder}
            aria-label={placeholder}
            {...(suggestions.open ? suggestions.list : commandList).ownerProps}
            onPaste={(e) => {
              const data = e.clipboardData;
              const files = pastedFiles(data);
              if (files.length === 0) {
                const { start, end } = field.selection();
                const linked =
                  linkOverSelection(text, start, end, data.getData("text/plain")) ??
                  pasteRich(text, start, end, data.getData("text/html"));
                if (linked) {
                  e.preventDefault();
                  rewrite(linked.text, linked.caret);
                }
                return;
              }
              // A clipboard holding a file is pasted as the file, even when it
              // holds text as well, as a copy from an office app does (a
              // picture of the selection beside its text). Saying so keeps the
              // text from going missing unremarked.
              e.preventDefault();
              addFiles(
                files,
                data.getData("text/plain").trim()
                  ? "The file from the clipboard is attached. The text copied with it was not pasted."
                  : undefined,
              );
            }}
            onChange={(e) => {
              // Left unstored, the change is undone: the box shows what it holds.
              if (held) return;
              const next = field.fromInput(e);
              // What was scheduled has been said; the next message starts afresh.
              later.clearNote();
              draft.edit(next.stored);
              if (!later.locked() && !recoveryBlocksSend)
                suggestions.update(e.target.value, e.target.selectionStart, next);
              if (e.target.value.trim()) client.sendTyping(channelId);
            }}
            onKeyDown={onKeyDown}
            onBlur={suggestions.close}
            className="message-input relative block max-h-[220px] w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[length:calc(15px*var(--text-scale))] leading-normal outline-none placeholder:text-ink-faint"
          />
        </div>
        {staged.note && (
          <p role="alert" className="px-4 pb-2 text-xs text-ink-dim">
            {staged.note}
          </p>
        )}
        {text.length > MESSAGE_TEXT_MAX - 1000 && (
          <p
            aria-live="polite"
            className={`px-4 pb-2 text-right text-xs ${text.length > MESSAGE_TEXT_MAX ? "text-alert" : "text-ink-faint"}`}
          >
            {formatCount(text.length)} / {formatCount(MESSAGE_TEXT_MAX)} characters
            {text.length > MESSAGE_TEXT_MAX ? " · Shorten your message to send it." : ""}
          </p>
        )}
        {threadRootId && mayPostInChannel && (
          // On a line of its own, as in Slack: in a thread panel the toolbar
          // row has no width to spare, and the checkbox wrapped beside it.
          <label className="mx-4 mb-1 flex w-fit cursor-pointer items-center gap-2 text-[13px] text-ink-dim">
            <input
              type="checkbox"
              checked={alsoToChannel}
              onChange={(e) => setAlsoToChannel(e.target.checked)}
              className="accent-[var(--color-copper)]"
            />
            Also send to channel
          </label>
        )}
        <div className="relative flex flex-wrap items-center gap-0.5 px-2 pb-2">
          {!guest && (
            // Discord's round plus, opening what can be added: a file, or a poll.
            <Menu
              label="Add to message"
              triggerLabel="Add to message"
              tooltip="Add to message"
              align="start"
              triggerClassName="touch-target group/attach flex size-8 items-center justify-center rounded-md"
              triggerContent={plus}
              items={[
                {
                  id: "upload",
                  label: "Upload a file",
                  icon: "attach",
                  onSelect: () => filePicker.current?.click(),
                },
                ...(shared || !mayPostPoll(role)
                  ? []
                  : [
                      {
                        id: "poll",
                        label: "Create a poll",
                        icon: "poll" as const,
                        onSelect: () => setPollQuestion(""),
                      },
                    ]),
              ]}
            />
          )}
          <FormattingToolbar
            key={draftKey}
            {...formatting.toolbarProps}
            placement="inline"
            onLinkDone={() => box.current?.focus()}
            onInsert={insertEmoji}
            onGif={mayPostGif(role) ? sendGif : undefined}
            preview={preview}
            onTogglePreview={() => setPreview((now) => !now)}
          />
          <span className="ml-auto flex min-w-0 items-center gap-0.5">
            {/* Only where it fits whole: a narrow composer, such as a thread's, cut it off mid-word. */}
            <span className="composer-hint mr-2 hidden min-w-0 truncate text-[12px] text-ink-faint @lg:inline">
              {later.note ??
                (text.trim() || attached.length > 0
                  ? enterSends
                    ? `${shortcutLabel("Enter")} to send · ${shortcutLabel("Shift+Enter")} for a new line`
                    : `${shortcutLabel("Mod+Enter")} to send · ${shortcutLabel("Enter")} for a new line`
                  : "")}
            </span>
            {/* A scheduled send cannot answer in place, so it is not offered while replying. */}
            {!guest && !replyTarget && (text.trim() || attached.length > 0) && (
              <SendLaterButton later={later} ref={scheduleButton} />
            )}
            {!guest && !archived && "MediaRecorder" in globalThis && (
              <ErrorBoundary fallback={<span hidden />}>
                <Suspense fallback={null}>
                  {/* A new conversation throws away a recording being made. */}
                  <VoiceButton
                    key={draftKey}
                    slot={voiceSlot}
                    onSend={sendAlone}
                    onNote={staged.setNote}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
            <Tooltip label="Send message" keys={shortcutLabel(enterSends ? "Enter" : "Mod+Enter")}>
              <button
                // Focus stays in the box, so a phone's keyboard stays up for the next message.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  send();
                  box.current?.focus();
                }}
                disabled={(!text.trim() && attached.length === 0) || text.length > MESSAGE_TEXT_MAX}
                aria-label="Send message"
                className="touch-target btn-shape flex size-8 items-center justify-center bg-copper text-ground hover:bg-copper-deep disabled:bg-transparent disabled:text-ink-faint/60"
              >
                <Icon name="send" size={16} />
              </button>
            </Tooltip>
          </span>
          {later.open && !replyTarget && (
            <SendLaterPicker
              anchor={scheduleButton}
              withFiles={attached.length > 0}
              onPick={schedule}
              onClose={later.close}
            />
          )}
        </div>
        <input
          ref={filePicker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </fieldset>
      {pollQuestion !== null && (
        <ErrorBoundary
          fallback={
            <p role="alert" className="px-2 pt-1 text-xs text-ink-dim">
              The poll window could not load. Reload the app to try again.
            </p>
          }
        >
          <Suspense fallback={null}>
            <PollDialog
              channelId={channelId}
              threadRootId={threadRootId}
              question={pollQuestion}
              onClose={() => setPollQuestion(null)}
              onSent={() => {
                // The /poll that opened it is done with.
                if (parseCommand(text)?.name === "poll") clearSent(draftKey);
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
  return (
    <>
      {limited && (
        <Suspense fallback={null}>
          <Limits
            channelId={channelId}
            threadRootId={threadRootId}
            alsoToChannel={alsoToChannel}
            hold={slowHold}
            onTimedOut={setTimedOut}
          />
        </Suspense>
      )}
      {!timedOut && composer}
    </>
  );
}
