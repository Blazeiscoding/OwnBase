import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ID, Message } from "@ownbase/protocol";
import { SEARCH_WORDS_MAX, parseSearchQuery } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import { useRecentSearches, type RecentSearch } from "../lib/recentSearches.js";
import { takeFilters, withFilter } from "../lib/searchFilters.js";
import { useTabs } from "../lib/useTabs.js";
import { useKeyed } from "../lib/useKeyed.js";
import { Dialog, DialogScroll } from "./Dialog.js";
import { inputCls } from "./TextField.js";
import { isImeKey } from "../lib/textInput.js";
import { Icon } from "./Icon.js";
import { ListStatus } from "./ListStatus.js";
import { EmptyState } from "./EmptyState.js";
import { LoadMore } from "./LoadMore.js";
import { Tooltip } from "./Tooltip.js";
import { RESULT_TABS, criteriaOf, keyOf, type ResultTab } from "./searchCriteria.js";
import { SearchFilters } from "./SearchFilters.js";
import { SortMenu } from "./SearchOrder.js";
import {
  FileResults,
  MessageResults,
  SearchResultList,
  focusFirstResult,
} from "./SearchResultList.js";
import { useConversationName } from "./useConversationName.js";
import { useSearchResults } from "./useSearchResults.js";

/** How long typing pauses before what is typed is searched. */
const LIVE_DELAY = 250;

const MODIFIER_HELP = [
  { token: "from:@name", what: "by one person" },
  { token: "in:#channel", what: "in one channel" },
  { token: "has:link", what: "has a link" },
  { token: "has:file", what: "has a file" },
  { token: "type:pdf", what: "has one kind of file" },
  { token: "after:2026-01-01", what: "after a day" },
  { token: "before:2026-02-01", what: "before a day" },
];

/**
 * Full-text search over the workspace's messages and the names of their
 * files (UX-51). Results come first, under the field and a row of filters as
 * chips: typed modifiers such as `from:@sam` become chips, and each chip is
 * one click to remove. It searches as it is typed, reads more as the end
 * scrolls into view, and stays current while open. Enter searches at once and
 * keeps the search among the recent ones, which show before anything is asked.
 */
export function SearchDialog(props: {
  onClose: () => void;
  onJump: (channelId: ID, messageId: ID) => void;
  channelId?: ID | null;
  /** Words to search for at once, as typed in the palette. */
  initialQuery?: string;
  /** Opens on `channelId` alone, from the conversation's own menu. */
  inConversation?: boolean;
}) {
  const recent = useRecentSearches();
  const channels = useWorkspace((s) => s.channels);
  const conversationName = useConversationName();
  const [opening] = useState(() => {
    const words = props.initialQuery?.trim().slice(0, 200) ?? "";
    const taken = takeFilters(words, words.length, true);
    const scope = props.inConversation && props.channelId ? props.channelId : "";
    const filters = taken.tokens.reduce<string[]>(withFilter, []);
    return {
      text: taken.text,
      filters,
      scope,
      criteria: words || scope ? criteriaOf(taken.text, filters, scope, "messages") : null,
    };
  });
  const [text, setText] = useState(opening.text);
  const [filters, setFilters] = useState<string[]>(opening.filters);
  const [scope, setScope] = useState(opening.scope);
  const [tab, setTab] = useState<ResultTab>("messages");
  const [help, setHelp] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const helpId = useId();
  /** Where the caret goes once a modifier typed in the field has become a chip. */
  const caret = useRef<number | null>(null);
  // Words brought from the palette were settled on there; a conversation's own
  // menu only opens search on it.
  const { asked, ask, settle, paged, error, terms, sort } = useSearchResults({
    opening: opening.criteria,
    settled: !!props.initialQuery?.trim(),
    remember: recent.remember,
    scroller,
  });

  const typed = criteriaOf(text, filters, scope, tab);
  const key = keyOf(typed);
  const criteria = useKeyed(key, () => typed);
  const query = criteria?.query ?? "";
  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const unreadable = parsed.invalid.length > 0;
  const { list: results } = paged;
  const messages = useMemo(
    () => (paged.items ?? []).filter((m) => !!channels[m.channelId]),
    [paged.items, channels],
  );

  useLayoutEffect(() => {
    if (caret.current === null || !field.current) return;
    field.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  // Results follow what is typed and chosen, once typing pauses. A date still
  // being written is left alone: the hints already say it is not one yet.
  // What was asked last is read, not followed: asking is this effect's doing.
  const askedAlready = useEffectEvent((question: string) => question === keyOf(asked));
  useEffect(() => {
    if (!criteria) {
      ask(null);
      return;
    }
    if (query.length > SEARCH_WORDS_MAX || unreadable || askedAlready(key)) return;
    const timer = setTimeout(
      () => ask((before) => (keyOf(before) === key ? before : criteria)),
      LIVE_DELAY,
    );
    return () => clearTimeout(timer);
  }, [criteria, key, query, unreadable, ask]);

  function run(e: React.SubmitEvent) {
    e.preventDefault();
    // Enter takes every modifier left in the field, finished or not.
    const taken = takeFilters(text, field.current?.selectionStart ?? text.length, true);
    const nextFilters = taken.tokens.reduce(withFilter, filters);
    if (taken.tokens.length > 0) {
      setFilters(nextFilters);
      setText(taken.text);
    }
    const settled = criteriaOf(taken.text, nextFilters, scope, tab);
    if (!settled || settled.query.length > SEARCH_WORDS_MAX) return;
    settle(settled);
  }

  function repeat(entry: RecentSearch) {
    const taken = takeFilters(entry.query, entry.query.length, true);
    const nextFilters = taken.tokens.reduce<string[]>(withFilter, []);
    setText(taken.text);
    setFilters(nextFilters);
    setScope(entry.channelId ?? "");
    setTab("messages");
    recent.remember(entry);
    ask(criteriaOf(taken.text, nextFilters, entry.channelId ?? "", "messages"));
  }

  const tabs = useTabs({
    label: "Results",
    tabs: RESULT_TABS,
    selected: tab,
    onSelect: (next) => {
      setTab(next);
      // Another tab is another question, asked at once rather than after a pause.
      const switched = criteriaOf(text, filters, scope, next);
      if (switched && switched.query.length <= SEARCH_WORDS_MAX && !unreadable) ask(switched);
    },
  });
  const files = useMemo(
    () => messages.flatMap((m) => m.files.map((file) => ({ file, message: m }))),
    [messages],
  );
  const shown = tab === "files" ? files.length : messages.length;
  const answeredHere = !!asked && paged.items !== null;
  /** How many results there are, said once there is an answer. */
  const count = `${shown} ${
    tab === "files" ? (shown === 1 ? "file" : "files") : shown === 1 ? "result" : "results"
  }${paged.nextCursor ? " so far" : ""}${terms.length > 0 ? ` · “${terms.join(" ")}”` : ""}`;

  function open(m: Message) {
    // A result someone opens is one they were looking for.
    if (asked) recent.remember(asked);
    props.onJump(m.channelId, m.id);
  }

  return (
    <Dialog startsInField title="Search messages" onClose={props.onClose} width={640} ownScroll>
      {/* The field and the filters stay in sight over what they found, to be
          changed from any way down the results. */}
      <form onSubmit={run} className="shrink-0 space-y-2 px-6 pb-3">
        <div className="flex gap-2">
          <input
            ref={field}
            aria-label="Search messages"
            enterKeyHint="search"
            maxLength={SEARCH_WORDS_MAX}
            value={text}
            onChange={(e) => {
              const typed = e.target.value;
              const taken = takeFilters(typed, e.target.selectionStart ?? typed.length);
              if (taken.tokens.length > 0) {
                setFilters((before) => taken.tokens.reduce(withFilter, before));
                caret.current = taken.caret;
              }
              setText(taken.text);
            }}
            onKeyDown={(e) => {
              // A form submits on Enter from a text field, which would run the
              // search on the Enter that picked an input method's candidate.
              if (e.key === "Enter" && isImeKey(e.nativeEvent)) e.preventDefault();
              // Down goes on to the results, which Up and Down then walk.
              if (e.key === "ArrowDown" && !e.altKey && focusFirstResult(list.current))
                e.preventDefault();
            }}
            placeholder="Search messages and file names"
            className={inputCls}
          />
          <Tooltip label="Search tips">
            <button
              type="button"
              aria-label="Search tips"
              aria-expanded={help}
              aria-controls={helpId}
              onClick={() => setHelp((open) => !open)}
              className="grid size-[38px] shrink-0 place-items-center rounded-lg border border-edge text-ink-dim transition-colors hover:bg-ink/[0.05] hover:text-ink aria-expanded:bg-ink/[0.05] aria-expanded:text-ink"
            >
              <Icon name="help" size={16} />
            </button>
          </Tooltip>
        </div>
        {query.length > SEARCH_WORDS_MAX && (
          <p role="alert" className="text-xs text-ink-dim">
            Shorten the search or remove a filter ({SEARCH_WORDS_MAX} characters maximum).
          </p>
        )}
        <SearchFilters
          filters={filters}
          setFilters={setFilters}
          scope={scope}
          setScope={setScope}
          channelId={props.channelId}
          onRemoved={() => field.current?.focus()}
        />
        {parsed.invalid.length > 0 && (
          <p className="flex flex-wrap gap-1.5 text-[12px]">
            {parsed.invalid.map((token) => (
              <span
                key={token}
                className="rounded-full border border-alert/40 px-2 py-0.5 text-alert"
              >
                not a date: {token}
              </span>
            ))}
          </p>
        )}
        <div
          id={helpId}
          hidden={!help}
          className="rounded-xl border border-edge p-3 text-[12px] text-ink-faint"
        >
          <p className="mb-2">Type a filter, then press Space to add it.</p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {MODIFIER_HELP.map((m) => (
              <li key={m.token}>
                <code className="rounded bg-ink/[0.06] px-1 font-mono text-ink-dim">{m.token}</code>{" "}
                {m.what}
              </li>
            ))}
          </ul>
        </div>
      </form>
      {/* Always there, and only its words change: a status region made
          together with its words is often not read out (see Toast). */}
      <p role="status" className="sr-only">
        {answeredHere ? count : ""}
      </p>
      <DialogScroll ref={scroller}>
        {!asked ? (
          <RecentSearches recent={recent} onRepeat={repeat} name={conversationName} />
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <div {...tabs.listProps} className="flex gap-1 rounded-lg bg-ink/[0.05] p-0.5">
                {RESULT_TABS.map((name) => (
                  <button
                    key={name}
                    {...tabs.tabProps(name)}
                    className="rounded-md px-2.5 py-1 text-[12px] font-medium text-ink-dim transition-colors hover:text-ink aria-selected:bg-ground aria-selected:text-ink aria-selected:shadow-sm"
                  >
                    {name === "messages" ? "Messages" : "Files"}
                  </button>
                ))}
              </div>
              {answeredHere && (
                <div className="flex min-w-0 items-center gap-2">
                  {/* Said by the region that is always there, above. */}
                  <p aria-hidden="true" className="min-w-0 text-xs text-ink-faint">
                    {count}
                  </p>
                  <SortMenu {...sort} />
                </div>
              )}
            </div>
            <div {...tabs.panelProps}>
              <ListStatus
                loading={paged.loading}
                placeholder={paged.items === null}
                loadingLabel="Searching…"
                error={paged.failed ? error : null}
                onRetry={() => results.retry()}
                empty={
                  paged.items !== null && shown === 0 && !paged.nextCursor
                    ? scope
                      ? // Opened from a conversation, search starts in it, so a
                        // word said elsewhere would otherwise look said nowhere.
                        `${tab === "files" ? "No files" : "Nothing"} in ${conversationName(scope)} matched.`
                      : tab === "files"
                        ? "No files matched. Try different words."
                        : "Nothing matched. Try different words."
                    : null
                }
                emptyAction={
                  scope
                    ? {
                        label: "Search all conversations",
                        run: () => {
                          setScope("");
                          field.current?.focus();
                        },
                      }
                    : undefined
                }
                emptyIcon={tab === "files" ? "file" : "search"}
              />
              <SearchResultList ref={list} busy={paged.loading || paged.refreshing}>
                {tab === "files" ? (
                  <FileResults files={files} terms={terms} onOpen={open} />
                ) : (
                  <MessageResults messages={messages} terms={terms} onOpen={open} />
                )}
              </SearchResultList>
              {paged.items !== null && !paged.loading && (
                <LoadMore
                  more={!!paged.nextCursor}
                  loading={paged.loadingMore}
                  failed={paged.moreFailed}
                  count={paged.items.length}
                  onMore={() => results.loadMore()}
                  scroller={scroller}
                />
              )}
            </div>
          </>
        )}
      </DialogScroll>
    </Dialog>
  );
}

/** Before anything is asked: the searches kept on this device, to ask again in one click. */
function RecentSearches(props: {
  recent: ReturnType<typeof useRecentSearches>;
  onRepeat: (entry: RecentSearch) => void;
  name: (id: ID) => string;
}) {
  const { recent } = props;
  const heading = useId();
  if (recent.items.length === 0 && !recent.error)
    return (
      <EmptyState>
        Search messages and file names. Add a filter above, or type one such as{" "}
        <code className="rounded bg-ink/[0.06] px-1 font-mono text-ink-dim">from:@name</code>.
      </EmptyState>
    );
  return (
    <section aria-labelledby={heading}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 id={heading} className="flex items-center gap-2 text-[13px] font-medium text-ink-dim">
          <Icon name="clock" size={14} className="text-ink-faint" />
          Recent searches
        </h3>
        <button
          type="button"
          disabled={recent.busy}
          className="shrink-0 text-xs font-medium text-ink-dim underline disabled:opacity-40"
          onClick={recent.clear}
        >
          Clear recent searches
        </button>
      </div>
      <p className="mb-2 text-xs text-ink-faint">
        Saved on this device for this account and workspace.
      </p>
      {recent.error && (
        <p role="status" className="mb-2 text-xs text-ink-dim">
          {recent.error}
        </p>
      )}
      <ul aria-label="Recent searches" className="space-y-1">
        {recent.items.map((entry) => {
          const scopeLabel = entry.channelId ? props.name(entry.channelId) : "All conversations";
          const gone = scopeLabel === "Unavailable conversation";
          return (
            <li
              key={JSON.stringify([entry.query, entry.channelId])}
              className="flex items-center gap-2"
            >
              <button
                type="button"
                disabled={gone}
                className="min-w-0 flex-1 rounded-lg px-2 py-1 text-left text-sm hover:bg-ink/[0.05] disabled:opacity-40"
                onClick={() => props.onRepeat(entry)}
              >
                <span className="block truncate">{entry.query || "All messages"}</span>
                <span className="block truncate text-xs text-ink-faint">{scopeLabel}</span>
              </button>
              <button
                type="button"
                disabled={recent.busy}
                aria-label={`Remove recent search: ${entry.query || "All messages"} (${scopeLabel})`}
                className="rounded-md p-1.5 text-ink-faint hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
                onClick={() => recent.remove(entry)}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
