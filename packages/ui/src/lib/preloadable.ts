import { useEffect, useEffectEvent, useState } from "react";

/**
 * A part of the app kept out of the first download but fetched soon after a
 * workspace opens, so it is usually here before it is wanted.
 */
export interface Preloadable<T> {
  /** Fetches it once; after a failure, the next call tries again. */
  load: () => Promise<T>;
  /**
   * It, once it has arrived, to draw directly rather than through a loading
   * state. Where a lazy copy is drawn until then, choose between the two once,
   * in state: chosen at every draw, the copy on screen is swapped for a fresh
   * one, and a press just made on it is lost.
   */
  loaded: () => T | null;
}

const everyLoad: (() => Promise<unknown>)[] = [];

export function preloadable<T>(fetch: () => Promise<T>): Preloadable<T> {
  let arrived: T | null = null;
  let loading: Promise<T> | null = null;
  const load = () =>
    (loading ??= fetch().then(
      (value) => (arrived = value),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));
  everyLoad.push(load);
  return { load, loaded: () => arrived };
}

/**
 * Fetches every part made with `preloadable`, a second after a workspace opens
 * (workspaceServices.ts). Failing here is not final: wanting the part fetches
 * it again.
 */
export function preloadAll(): void {
  for (const load of everyLoad) load().catch(() => undefined);
}

/**
 * The part once it has arrived, or null, drawing again as it does. It is
 * asked for while `wanted`, and again after a failure when `wanted` becomes
 * another value. `onFail` hears of a part that could not come.
 */
export function useArrived<T>(
  part: Preloadable<T>,
  wanted: unknown,
  onFail?: () => void,
): T | null {
  const [, arrived] = useState(0);
  const failed = useEffectEvent(() => onFail?.());
  useEffect(() => {
    if (!wanted || part.loaded()) return;
    let alive = true;
    part.load().then(
      () => alive && arrived((version) => version + 1),
      () => alive && failed(),
    );
    return () => {
      alive = false;
    };
  }, [part, wanted]);
  return part.loaded();
}
