import type { Platform } from "../platform.js";
import { useLoad } from "./useLoad.js";

/** How long "Not now" keeps a notice away on this device: two weeks. */
export const NOTICE_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

type Storage = Platform["storage"];

/** Whether "Not now" was pressed under `key` less than two weeks ago. A failed read is a no. */
export function snoozedUnder(storage: Storage, key: string): Promise<boolean> {
  return storage
    .get<number>(key)
    .then((at) => typeof at === "number" && Date.now() - at < NOTICE_SNOOZE_MS)
    .catch(() => false);
}

/** Remembers "Not now" under `key`. A courtesy: if it cannot be saved, the notice is still gone. */
export function keepSnoozed(storage: Storage, key: string): void {
  storage.set(key, Date.now()).catch(() => {});
}

/**
 * Whether a notice was put away under `key`: null until storage answers, so
 * a snoozed notice does not flash first, and while there is no key, as for a
 * notice that has nothing to say.
 */
export function useSnoozed(
  storage: Storage,
  key: string | null,
): { snoozed: boolean | null; snooze: () => void } {
  const { value, set } = useLoad(() => (key ? snoozedUnder(storage, key) : null), [storage, key]);
  return {
    snoozed: value ?? null,
    snooze: () => {
      if (!key) return;
      set(true);
      keepSnoozed(storage, key);
    },
  };
}
