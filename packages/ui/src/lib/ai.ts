import { useSyncExternalStore } from "react";
import type { ID } from "@ownbase/protocol";

/*
 * What the first screen needs to know about AI (K30): which messages this
 * person asked to read translated, and where each open conversation's unread
 * began. Summaries, translations and settings themselves load on first use.
 */

type Listener = () => void;

/** A small store of values by id, read with `useSyncExternalStore`. */
function keyed<T>() {
  const values = new Map<ID, T>();
  const listeners = new Set<Listener>();
  const tell = () => listeners.forEach((listener) => listener());
  const subscribe = (listener: Listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    get: (id: ID) => values.get(id),
    set(id: ID, value: T | undefined) {
      if (values.get(id) === value) return;
      if (value === undefined) values.delete(id);
      else values.set(id, value);
      tell();
    },
    use: (id: ID) => useSyncExternalStore(subscribe, () => values.get(id)),
  };
}

/**
 * A message shown in the reader's language rather than as written, on this
 * device only: being asked for, asked, or refused. `of` is the text it is a
 * translation of, so an edit since shows the message as written again.
 */
export type ShownTranslation =
  | { kind: "asking"; of: string }
  | { kind: "done"; of: string; text: string }
  | { kind: "failed"; of: string; problem: string };
const translations = keyed<ShownTranslation>();
export const setTranslation = (messageId: ID, shown: ShownTranslation) =>
  translations.set(messageId, shown);
export const translationOf = (messageId: ID) => translations.get(messageId);
export const showOriginal = (messageId: ID) => translations.set(messageId, undefined);
/** How the message shows now, if translated and not edited since. */
export function useTranslation(messageId: ID, text: string): ShownTranslation | undefined {
  const shown = translations.use(messageId);
  return shown?.of === text ? shown : undefined;
}

/**
 * The read mark a conversation was opened at, while others have written
 * since: what Summarise unread covers. The timeline knows it; the header's
 * menu asks here.
 */
const unreadFrom = keyed<number>();
export const noteUnreadFrom = (channelId: ID, seq: number | null) =>
  unreadFrom.set(channelId, seq ?? undefined);
export const useUnreadFrom = (channelId: ID): number | undefined => unreadFrom.use(channelId);
