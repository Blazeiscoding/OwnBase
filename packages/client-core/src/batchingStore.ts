import type { StoreApi } from "zustand/vanilla";

/**
 * A store zustand's `useStore` reads like its own, which can also hold its
 * listeners back for a while. A held store still changes its state at once,
 * so code reading it in between sees every change; only the telling waits,
 * and then listeners hear once, with the state now and the state when the
 * hold began. Every listener here compares the two, so one coalesced pair
 * tells them what many single steps would have.
 */
export interface BatchingStore<T> extends StoreApi<T> {
  /**
   * Holds listeners until `endBatch`, or until `limitMs` have passed, so a
   * hold whose end never comes cannot freeze what the user sees. Holding again
   * while held changes nothing.
   */
  beginBatch(limitMs?: number): void;
  /** Lets listeners go, telling them once if anything changed while held. */
  endBatch(): void;
  /**
   * While held, a set that objects made during the hold can join, so a later
   * change in the same hold may write into them rather than copy them again.
   * No listener has seen anything made after the hold began, and the state it
   * will be told about as before is the one from when it began, which no such
   * object is part of. A new set each hold; none while listeners hear every
   * change, since each change is then told and must stay as it was told.
   */
  heldRecords(): WeakSet<object> | undefined;
}

/** Whether `patch` gives any part of `state` a new value. */
function changes<T extends object>(state: T, patch: Partial<T>): boolean {
  for (const key in patch) if (!Object.is(patch[key], state[key])) return true;
  return false;
}

export function createBatchingStore<T extends object>(initial: () => T): BatchingStore<T> {
  type Listener = (state: T, previous: T) => void;
  const listeners = new Set<Listener>();
  const initialState = initial();
  let state = initialState;
  /** The state when the hold began, or null while listeners hear every change. */
  let heldFrom: T | null = null;
  let limit: ReturnType<typeof setTimeout> | null = null;
  let held: WeakSet<object> | undefined;

  const tell = (now: T, before: T) => {
    for (const listener of listeners) listener(now, before);
  };

  const setState: StoreApi<T>["setState"] = (partial: unknown, replace?: boolean) => {
    const next =
      typeof partial === "function" ? (partial as (s: T) => T | Partial<T>)(state) : partial;
    if (Object.is(next, state)) return;
    // A change that leaves every part as it was is told to nobody: each telling
    // runs a selector for every part of every row on screen.
    if (!replace && typeof next === "object" && next !== null && !changes(state, next as T)) return;
    const previous = state;
    state =
      replace || typeof next !== "object" || next === null ? (next as T) : { ...state, ...next };
    if (heldFrom === null) tell(state, previous);
  };

  const endBatch = () => {
    if (limit !== null) clearTimeout(limit);
    limit = null;
    const before = heldFrom;
    heldFrom = null;
    held = undefined;
    if (before !== null && before !== state) tell(state, before);
  };

  return {
    getState: () => state,
    getInitialState: () => initialState,
    setState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    beginBatch: (limitMs) => {
      if (heldFrom !== null) return;
      heldFrom = state;
      held = new WeakSet();
      if (limitMs !== undefined) limit = setTimeout(endBatch, limitMs);
    },
    endBatch,
    heldRecords: () => held,
  };
}
