import type { ID } from "@ownbase/protocol";
import { kindOf } from "../lib/searchFilters.js";

export const RESULT_TABS = ["messages", "files"] as const;
export type ResultTab = (typeof RESULT_TABS)[number];

/** One question for the server: the words with their filters, and the one conversation, if any. */
export interface SearchCriteria {
  query: string;
  channelId?: ID;
}

/** One search's words and conversation as a single comparable value. */
export const keyOf = (criteria: SearchCriteria | null) =>
  JSON.stringify(criteria ? [criteria.query, criteria.channelId ?? null] : null);

/**
 * What is searched for: the words, then the filters, in one order, so the same
 * search is always asked the same way. The Files tab asks only for messages
 * with files, unless a filter already does. Null when nothing is asked.
 */
export function criteriaOf(
  text: string,
  filters: readonly string[],
  scope: string,
  tab: ResultTab,
): SearchCriteria | null {
  const words = [text.trim(), ...filters];
  if (
    tab === "files" &&
    !filters.some((filter) => filter === "has:file" || kindOf(filter) === "type")
  )
    words.push("has:file");
  const query = words.filter(Boolean).join(" ");
  if (!text.trim() && filters.length === 0 && !scope) return null;
  return { query, channelId: scope || undefined };
}
