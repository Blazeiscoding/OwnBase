import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MESSAGE_TEXT_MAX, isRoom, type Message } from "@ownbase/protocol";
import { ApiError, refusalReason } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import {
  FormattingToolbar,
  formatLink,
  formatQuote,
  linkShortcut,
  quoteShortcut,
  type FormattingToolbarHandle,
  formatList,
  formatText,
  formattingShortcut,
  listShortcut,
  type ListKind,
} from "./FormattingToolbar.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { MentionTags } from "./MentionTags.js";
import { insideCodeBlock, isImeKey, linkOverSelection, pasteRich } from "../lib/textInput.js";
import { useMentionField } from "../lib/useMentionField.js";
import { SuggestionList, useSuggestions } from "./Suggestions.js";
import { editDraftKey } from "@ownbase/client-core";
import { readEditDraft, type EditDraft } from "../lib/drafts.js";
import { markdownLinks } from "../lib/markdownLinks.js";
import { formatCount } from "../lib/format.js";

/** Refusals by the workspace's message rules (K25), said in the server's words. */
const RULE_REFUSALS = new Set(["word_not_allowed", "links_not_allowed", "too_many_mentions"]);

export function MessageEditor({ message, onClose }: { message: Message; onClose: () => void }) {
  const client = useClient();
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const draftKey = editDraftKey(message.channelId, message.id);
  const savedDraft = useWorkspace((s) => s.drafts[draftKey]);
  const [kept] = useState(() => readEditDraft(client.state.drafts[draftKey]));
  const [draft, setDraft] = useState(kept?.text ?? message.text);
  /** The words this edit started from. */
  const [base, setBase] = useState(kept?.base ?? message.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  const saving = useRef(false);
  const touched = useRef(false);
  // Changed to what this edit would save, as when a save whose answer was lost
  // went through, is no conflict.
  const changedElsewhere = message.text !== base && message.text !== draft.trim();
  // autoFocus leaves the caret before the first word, so typing at once went in
  // front of the message; an edit goes on from the end, as in Slack.
  useLayoutEffect(() => {
    const end = box.current?.value.length ?? 0;
    box.current?.setSelectionRange(end, end);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const other = readEditDraft(savedDraft);
    if (touched.current || !other) return;
    setDraft(other.text);
    if (other.base !== undefined) setBase(other.base);
  }, [savedDraft]);

  function keep(text: string, from: string) {
    // An emptied box keeps nothing, so the edit starts from the message again.
    client.setDraft(
      draftKey,
      text.trim() ? JSON.stringify({ text, base: from } satisfies EditDraft) : "",
    );
  }

  function change(text: string, from = base) {
    touched.current = true;
    setDraft(text);
    keep(text, from);
  }

  // The box shows mentions as names; `draft` keeps them as ids, as saved.
  const field = useMentionField(draft, box, (text) => change(text), users, channels);
  const room = useWorkspace((s) => {
    const type = s.channels[message.channelId]?.type;
    return isRoom(type);
  });
  const suggestions = useSuggestions({
    field,
    box,
    apply: (text, caret) => {
      if (!saving.current) field.edit(text, caret);
    },
    room,
  });

  function format(marker: string, placeholder: string, block = false) {
    if (!box.current || saving.current) return;
    const { start, end } = field.selection();
    const next = formatText(draft, start, end, marker, placeholder, block);
    field.edit(next.text, next.selectionStart, next.selectionEnd);
  }

  function list(kind: ListKind) {
    if (!box.current || saving.current) return;
    const { start, end } = field.selection();
    const next = formatList(draft, start, end, kind);
    field.edit(next.text, next.selectionStart, next.selectionEnd);
  }

  function quote() {
    if (!box.current || saving.current) return;
    const { start, end } = field.selection();
    const next = formatQuote(draft, start, end);
    field.edit(next.text, next.selectionStart, next.selectionEnd);
  }

  function link(url: string) {
    if (!box.current || saving.current) return;
    const { start, end } = field.selection();
    const next = formatLink(draft, start, end, url);
    field.edit(next.text, next.selectionStart, next.selectionEnd);
  }
  const toolbar = useRef<FormattingToolbarHandle>(null);

  function cancel() {
    if (saving.current) return;
    client.setDraft(draftKey, "");
    onClose();
  }

  async function save() {
    if (saving.current || !draft.trim() || draft.length > MESSAGE_TEXT_MAX) return;
    if (draft.trim() === message.text) {
      cancel();
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    keep(draft, base);
    // What this window has of the message: the words the edit started from,
    // or, once the author has seen they changed and chosen to save anyway,
    // the words they chose to replace. Anything newer is refused.
    const failure = await client.editMessage(message.id, markdownLinks(draft.trim()), message.text);
    saving.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (!failure) {
      client.setDraft(draftKey, "");
      onClose();
      return;
    }
    setError(
      failure.status === 404
        ? "This message is no longer available. Your edit is still here."
        : failure.code === "message_changed"
          ? "This message changed before your edit was saved. Nothing was overwritten, and your text is still here."
          : // The workspace's message rules (K25), in the server's words.
            RULE_REFUSALS.has(failure.code)
            ? `${refusalReason(failure) ?? "The workspace did not accept this edit."} Your text is still here.`
            : // It answered, so the connection is not what to wait for.
              failure.status >= 500
              ? "The workspace could not save this edit. Your text is still here. Try again in a moment."
              : failure.status !== 0
                ? "The workspace did not accept this edit. Your text is still here."
                : "Could not save this edit. Your text is still here. Try again when you're back online.",
    );
  }

  return (
    <div className="mt-1">
      {changedElsewhere && (
        <div role="status" className="mb-2 text-xs text-ink-dim">
          This message changed while you were editing.{" "}
          <button
            disabled={busy}
            className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
            onClick={() => {
              setBase(message.text);
              change(message.text, message.text);
              setError(null);
            }}
          >
            Use the current message
          </button>
          , or save your version below.
          <blockquote
            aria-label="Current message"
            className="bidi-text mt-1 line-clamp-3 border-l-2 border-edge pl-2 whitespace-pre-wrap text-ink"
          >
            <Mrkdwn
              text={message.text}
              users={users}
              channels={channels}
              selfId={client.state.self?.id}
            />
          </blockquote>
        </div>
      )}
      <div className="relative">
        {/* Outside the fieldset, which clips what overflows its rounded corners. */}
        <SuggestionList suggestions={suggestions} className="left-0 right-0" />
        <fieldset
          disabled={busy}
          className="min-w-0 overflow-hidden rounded-lg border border-copper/60 bg-ground"
        >
          <FormattingToolbar
            ref={toolbar}
            onFormat={format}
            onLink={link}
            onQuote={quote}
            onLinkDone={() => box.current?.focus()}
            onList={list}
            onInsert={(emoji) => {
              const next = field.replaceSelection(emoji);
              field.edit(next.stored, next.caret);
            }}
            preview={preview}
            onTogglePreview={() => setPreview((v) => !v)}
          />
          {preview && (
            <div
              aria-label="Edit preview"
              className="bidi-text max-h-36 overflow-y-auto border-b border-edge px-3 py-2 text-sm"
            >
              <Mrkdwn
                text={draft}
                users={users}
                channels={channels}
                selfId={client.state.self?.id}
              />
            </div>
          )}
          <div className="relative">
            <MentionTags doc={field.doc} box={box} />
            <textarea
              dir="auto"
              ref={box}
              value={field.doc.shown}
              // eslint-disable-next-line jsx-a11y/no-autofocus -- Edit swaps the message for this box, which takes focus in its place
              autoFocus
              aria-label="Edit message"
              {...suggestions.list.ownerProps}
              onChange={(e) => {
                const next = field.fromInput(e);
                change(next.stored);
                suggestions.update(e.target.value, e.target.selectionStart, next);
              }}
              onBlur={suggestions.close}
              onPaste={(e) => {
                if (e.clipboardData.files.length > 0) return;
                const { start, end } = field.selection();
                const linked =
                  linkOverSelection(draft, start, end, e.clipboardData.getData("text/plain")) ??
                  pasteRich(draft, start, end, e.clipboardData.getData("text/html"));
                if (!linked || saving.current) return;
                e.preventDefault();
                field.edit(linked.text, linked.caret);
              }}
              onKeyDown={(e) => {
                // Enter confirms an IME candidate rather than saving the edit.
                if (isImeKey(e.nativeEvent)) return;
                if (suggestions.keyDown(e)) return;
                field.onKeyDown(e);
                if ((e.ctrlKey || e.metaKey) && !e.altKey) {
                  const marker = formattingShortcut(e.key, e.shiftKey);
                  if (marker) {
                    e.preventDefault();
                    format(marker, "text");
                    return;
                  }
                  const listed = listShortcut(e);
                  if (listed) {
                    e.preventDefault();
                    list(listed);
                    return;
                  }
                  if (quoteShortcut(e)) {
                    e.preventDefault();
                    quote();
                    return;
                  }
                  if (linkShortcut(e)) {
                    e.preventDefault();
                    toolbar.current?.openLink();
                    return;
                  }
                  // Saves from anywhere, a code block included, as it sends in the composer.
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!changedElsewhere) void save();
                    return;
                  }
                }
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  // A new line of the code, not half a code block saved.
                  !insideCodeBlock(e.currentTarget.value, e.currentTarget.selectionStart)
                ) {
                  e.preventDefault();
                  if (!changedElsewhere) void save();
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  cancel();
                }
              }}
              rows={Math.min(8, Math.max(2, draft.split("\n").length))}
              className="message-input relative block max-h-64 w-full resize-y bg-transparent px-3 py-2 text-[length:calc(15px*var(--text-scale))] outline-none"
            />
          </div>
          <div className="flex items-center justify-between gap-2 px-3 pb-2 text-xs">
            <span className={draft.length > MESSAGE_TEXT_MAX ? "text-alert" : "text-ink-faint"}>
              {formatCount(draft.length)} / {formatCount(MESSAGE_TEXT_MAX)}
            </span>
            <div className="flex gap-3">
              <button type="button" className="text-ink-dim" onClick={cancel}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-shape bg-copper px-3 py-1 font-medium text-ground disabled:opacity-40"
                disabled={!draft.trim() || draft.length > MESSAGE_TEXT_MAX}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : changedElsewhere ? "Save my version" : "Save"}
              </button>
            </div>
          </div>
        </fieldset>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-alert">
          {error}
        </p>
      )}
      <p className="mt-1 text-xs text-ink-faint">
        Enter to save · Shift+Enter for a new line · Esc to cancel
      </p>
    </div>
  );
}
