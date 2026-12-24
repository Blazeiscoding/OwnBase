import { useMemo } from "react";
import { SEARCH_SORTS, parseSearchQuery, type SearchSort } from "@ownbase/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { usePlatform } from "../context.js";
import type { Platform } from "../platform.js";
import { perDevice } from "../lib/perDevice.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import type { SearchCriteria } from "./searchCriteria.js";

const SORT_LABELS: Record<SearchSort, string> = {
  relevant: "Most relevant",
  newest: "Newest first",
  oldest: "Oldest first",
};

const SORT_KEY = "search-sort";

/**
 * The order results come in, kept on this device (K15): Most relevant until
 * another is chosen. Read once a session, so a search waits for it only the
 * first time it opens; one that could not be read is Most relevant.
 */
const sortChoiceOf = perDevice((platform: Platform) => {
  const store = createStore(() => ({ sort: "relevant" as SearchSort, loaded: false }));
  platform.storage.get<unknown>(SORT_KEY).then(
    (saved) => {
      if (store.getState().loaded) return;
      const known = SEARCH_SORTS.find((sort) => sort === saved);
      store.setState({ sort: known ?? "relevant", loaded: true });
    },
    () => store.setState({ loaded: true }),
  );
  return {
    store,
    choose: (sort: SearchSort) => {
      store.setState({ sort, loaded: true });
      // A courtesy: if it cannot be kept, this search is still in that order.
      platform.storage.set(SORT_KEY, sort).catch(() => {});
    },
  };
});

/** The order the results of `asked` come in, and whether the kept choice has been read yet. */
export function useSearchOrder(asked: SearchCriteria | null) {
  const { store, choose } = sortChoiceOf(usePlatform());
  const { sort, loaded } = useStore(store);
  const hasWords = useMemo(
    () => !!asked && parseSearchQuery(asked.query).terms.length > 0,
    [asked],
  );
  // With no words there is nothing to rank by, so newest first it is.
  const order: SearchSort = sort === "relevant" && !hasWords ? "newest" : sort;
  return { order, loaded, hasWords, choose };
}

/** Says the order the results are in, and changes it. */
export function SortMenu({ order, hasWords, choose }: ReturnType<typeof useSearchOrder>) {
  return (
    <Menu
      label="Sort results"
      items={SEARCH_SORTS.filter((each) => hasWords || each !== "relevant").map((each) => ({
        id: each,
        label: SORT_LABELS[each],
        checked: order === each,
        onSelect: () => choose(each),
      }))}
      width={200}
      triggerLabel={`Sort: ${SORT_LABELS[order]}`}
      triggerClassName="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.05] hover:text-ink aria-expanded:bg-ink/[0.05] aria-expanded:text-ink"
      triggerContent={
        <>
          {SORT_LABELS[order]}
          <Icon name="chevronDown" size={12} />
        </>
      }
    />
  );
}
