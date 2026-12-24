import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ApiError } from "@ownbase/client-core";
import { parseSearchQuery, type ID, type Message } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { failureText } from "../lib/failure.js";
import { usePagedList } from "../lib/pagedList.js";
import { keyOf, type SearchCriteria } from "./searchCriteria.js";
import { useSearchOrder } from "./SearchOrder.js";

/** How many results each read brings. */
const PAGE_SIZE = 30;

/** The latest change heard in any conversation these results come from. */
function latestChange(messages: readonly Message[], changedContent: Record<ID, number>): number {
  let latest = 0;
  for (const message of messages) latest = Math.max(latest, changedContent[message.channelId] ?? 0);
  return latest;
}

/**
 * What was last asked of the server and the results it gave, a page at a time
 * and kept current while they show. `opening` is asked at once; `settled` when
 * someone had already settled on it. `remember` keeps a search among the
 * recent ones, and `scroller` is what the results scroll in.
 */
export function useSearchResults({
  opening,
  settled,
  remember,
  scroller,
}: {
  opening: SearchCriteria | null;
  settled: boolean;
  remember: (criteria: SearchCriteria) => void;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const client = useClient();
  /** What was last asked of the server, which can lag what is typed by a pause. */
  const [asked, setAsked] = useState(opening);
  const [error, setError] = useState<string | null>(null);
  /** The words of the question the results on show answer, which may not be the one out. */
  const [shownQuery, setShownQuery] = useState<string | null>(null);
  /** A search Enter settled on, to keep among the recent ones once it answers. */
  const committed = useRef<string | null>(settled && opening ? keyOf(opening) : null);
  /** The question the results showing answer. */
  const answered = useRef<string | null>(null);
  /** That question and the order its results are in. */
  const answeredList = useRef<string | null>(null);
  /** The results last scrolled to the top for, so only a new question or order moves them. */
  const scrolledFor = useRef<string | null>(null);
  /** How far changes had got in the results' conversations when they were asked for. */
  const heard = useRef(0);

  const askedKey = keyOf(asked);
  const terms = useMemo(() => parseSearchQuery(shownQuery ?? "").terms, [shownQuery]);
  const sort = useSearchOrder(asked);
  const listKey = `${askedKey}|${sort.loaded ? sort.order : ""}`;

  const paged = usePagedList<Message>(
    async (cursor, signal) => {
      if (!asked) {
        answered.current = null;
        answeredList.current = null;
        return { items: [], nextCursor: null };
      }
      // The order kept on this device is read before the first search, so it
      // is not asked twice. Being read is a new list, and ends this one.
      if (!sort.loaded) {
        if (!signal.aborted)
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
        return { items: [], nextCursor: null };
      }
      const known = client.state.changedContent;
      const question = keyOf(asked);
      const found = await client.search(asked.query, PAGE_SIZE, {
        cursor,
        channelId: asked.channelId,
        sort: sort.order,
        signal,
      });
      if (signal.aborted) return { items: [], nextCursor: null };
      if (found instanceof ApiError) {
        if (!cursor)
          setError(
            found.code === "invalid_search_date"
              ? found.message
              : failureText("Could not search this workspace.", found, "Try again."),
          );
        // A paged list keeps what it showed and offers Retry when a page fails.
        throw found;
      }
      // Measured against what was known when this was asked: a change that
      // arrived while it was out may not be in the answer, and asks once more.
      const latest = latestChange(found.messages, known);
      heard.current = cursor ? Math.max(heard.current, latest) : latest;
      if (!cursor) {
        answered.current = question;
        answeredList.current = listKey;
        setShownQuery(asked.query);
        setError(null);
        // Only a search someone settled on is kept, not each one typed on the way.
        if (committed.current === question) {
          committed.current = null;
          remember(asked);
        }
      }
      return { items: found.messages, nextCursor: found.nextCursor };
    },
    listKey,
    // The answer to the last question stays on show until the next one's comes.
    { keep: true },
  );
  const { list: results } = paged;

  // The results are a copy. When a conversation among them has had a message
  // edited or taken away since they were asked for, or has been left, they
  // are read again in place, so nothing deleted stays on show (Q07). A read
  // still out is left to finish: its answer is measured when it comes.
  const changed = useWorkspace((s) => latestChange(paged.items ?? [], s.changedContent));
  useEffect(() => {
    if (paged.loading || paged.refreshing || changed <= heard.current) return;
    heard.current = changed;
    results.refresh();
  }, [changed, paged.loading, paged.refreshing, results]);

  // A new question's answer is read from its top; one read again stays put.
  useLayoutEffect(() => {
    if (answeredList.current === scrolledFor.current) return;
    scrolledFor.current = answeredList.current;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [paged.items, scroller]);

  /** Asks at once, and keeps the search among the recent ones once it is answered. */
  function settle(criteria: SearchCriteria) {
    const key = keyOf(criteria);
    committed.current = key;
    if (key !== askedKey) {
      setAsked(criteria);
      return;
    }
    // Already asked as it was typed: keep it, wait for its answer, or ask again.
    if (paged.failed) results.retry();
    else if (!paged.loading && answered.current === key) {
      committed.current = null;
      remember(criteria);
    }
  }

  return { asked, ask: setAsked, settle, paged, error, terms, sort };
}
