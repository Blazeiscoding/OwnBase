import type { ReactNode, RefObject } from "react";
import type { FileMeta, Message } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { formatBytes, formatFull } from "../lib/format.js";
import { iconFor } from "./Attachments.js";
import { Icon } from "./Icon.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { useConversationName } from "./useConversationName.js";
import { When } from "./When.js";

/** One file found, and the message it is on. */
interface FoundFile {
  file: FileMeta;
  message: Message;
}

/** A file's name with the words searched for marked, as message text marks them. */
function markTerms(value: string, terms: readonly string[]): ReactNode {
  const words = [...new Set(terms.filter((term) => term.trim()))].sort(
    (a, b) => b.length - a.length,
  );
  if (words.length === 0) return value;
  const pattern = new RegExp(
    words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "giu",
  );
  const parts: ReactNode[] = [];
  let previous = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index > previous) parts.push(value.slice(previous, match.index));
    parts.push(
      <mark key={match.index} className="rounded bg-copper/25 text-ink">
        {match[0]}
      </mark>,
    );
    previous = match.index + match[0].length;
  }
  if (previous < value.length) parts.push(value.slice(previous));
  return parts;
}

/** The files attached to a result, by name, so one found by its name shows why. */
function Attachments({ files, terms }: { files: FileMeta[]; terms: readonly string[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Attachments" className="mt-2 flex flex-wrap gap-1.5">
      {files.map((file) => (
        <li
          key={file.id}
          className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-edge px-2 py-1 text-xs"
        >
          <Icon name="file" size={13} />
          <span className="truncate">{markTerms(file.name, terms)}</span>
          <span className="shrink-0 text-ink-faint">{formatBytes(file.size)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The results' own buttons, in the order they show, which Up and Down walk. */
const openButtons = (list: HTMLElement | null) => [
  ...(list?.querySelectorAll<HTMLButtonElement>("[data-search-open]") ?? []),
];

/** Puts focus on the first result. False when there is none. */
export function focusFirstResult(list: HTMLElement | null): boolean {
  const first = openButtons(list)[0];
  first?.focus();
  return !!first;
}

/** The results, whose buttons Up and Down walk. */
export function SearchResultList({
  ref: list,
  busy,
  children,
}: {
  ref: RefObject<HTMLUListElement | null>;
  busy: boolean;
  children: ReactNode;
}) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- arrow keys move between the results' buttons inside the list
    <ul
      ref={list}
      className="space-y-2"
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const buttons = openButtons(list.current);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (index < 0) return;
        e.preventDefault();
        buttons[
          Math.max(0, Math.min(buttons.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))
        ]?.focus();
      }}
    >
      {children}
    </ul>
  );
}

/** What is found: messages, each with its words and what is attached to it. */
export function MessageResults({
  messages,
  terms,
  onOpen,
}: {
  messages: Message[];
  terms: readonly string[];
  onOpen: (message: Message) => void;
}) {
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const conversationName = useConversationName();
  const selfId = useClient().state.self?.id ?? "";
  return messages.map((m) => {
    const ch = channels[m.channelId];
    // A one-to-one conversation is named by its other person:
    // their own message needs no author, but one of yours does,
    // as does every message in a group.
    const others = (ch?.memberIds ?? []).filter((id) => id !== selfId);
    const namedAbove = ch?.type === "dm" && others.length === 1 && others[0] === m.userId;
    return (
      <li
        key={m.id}
        className="rounded-xl border border-edge p-3 transition-colors hover:bg-ink/[0.025]"
      >
        <div className="mb-1 flex items-baseline gap-2 text-[12px] text-ink-faint">
          <span className="font-semibold text-ink-dim">{conversationName(m.channelId)}</span>
          {!namedAbove && <span>{users[m.userId]?.displayName}</span>}
          <time
            dateTime={new Date(m.createdAt).toISOString()}
            title={formatFull(m.createdAt)}
            className="ml-auto text-right"
          >
            <When at={m.createdAt} />
          </time>
        </div>
        <div className="bidi-text text-sm">
          <Mrkdwn text={m.text} users={users} channels={channels} highlightTerms={terms} />
        </div>
        <Attachments files={m.files} terms={terms} />
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-ink-faint">
          <span>{m.threadRootId ? "Thread reply" : "Message"}</span>
          <button
            type="button"
            data-search-open
            className="inline-flex items-center gap-1 font-medium text-ink-dim hover:text-ink"
            onClick={() => onOpen(m)}
          >
            Open in conversation
            <Icon name="arrow" size={12} />
          </button>
        </div>
      </li>
    );
  });
}

/** What is found on the Files tab: the files alone, each opening the message it is on. */
export function FileResults({
  files,
  terms,
  onOpen,
}: {
  files: FoundFile[];
  terms: readonly string[];
  onOpen: (message: Message) => void;
}) {
  const users = useWorkspace((s) => s.users);
  const conversationName = useConversationName();
  return files.map(({ file, message: m }) => (
    <li key={file.id}>
      <button
        type="button"
        data-search-open
        onClick={() => onOpen(m)}
        className="flex w-full items-center gap-3 rounded-xl border border-edge p-3 text-left transition-colors hover:bg-ink/[0.025]"
      >
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-ink/[0.05] text-ink-dim">
          <Icon name={iconFor(file.mime, file.name)} size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink">
            {markTerms(file.name, terms)}
          </span>
          <span className="block truncate text-xs text-ink-faint">
            {conversationName(m.channelId)} · {users[m.userId]?.displayName} ·{" "}
            <time dateTime={new Date(m.createdAt).toISOString()} title={formatFull(m.createdAt)}>
              <When at={m.createdAt} />
            </time>
          </span>
        </span>
        <span className="shrink-0 text-xs text-ink-faint">{formatBytes(file.size)}</span>
      </button>
    </li>
  ));
}
