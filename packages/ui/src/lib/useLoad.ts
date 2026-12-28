import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type DependencyList,
} from "react";
import { ApiError } from "@ownbase/client-core";

/** A value something was asked for, and how the asking stands. */
export interface Loaded<T> {
  /** The answer, once there is one. Asking again, or failing to, leaves it. */
  value: T | undefined;
  /** Why the latest answer was a failure, or null. It stays while the next ask is out. */
  error: Error | null;
  /** An answer is on its way. False when there was nothing to ask. */
  loading: boolean;
  /** Asks again, keeping what is shown meanwhile. */
  reload: () => void;
  /** Puts a value in its place, such as what a save answered. */
  set: (value: T | ((now: T | undefined) => T | undefined)) => void;
}

interface Settled<T> {
  /** What was asked: the `ask` of those dependencies. */
  ask: unknown;
  /** Which asking of it this answers; null for a value set before any answer. */
  round: { turn: number; again: unknown } | null;
  value: T | undefined;
  error: Error | null;
}

/**
 * Asks for something and holds the answer: on mount, whenever `deps` change,
 * and on `reload`. An answer that comes after a newer ask, or once the
 * component is gone, is dropped, and its signal is aborted.
 *
 * `ask` answers with the value or an ApiError, or rejects; both failures land
 * in `error`. It returns nothing while there is nothing to ask.
 *
 * The value belongs to its `deps`: when they change it is gone at once, so one
 * conversation never shows another's. `again` is for what only means "look
 * again", such as a count of changes: it asks anew and leaves the value up.
 *
 * `onValue` is told each answer as it lands, for a form that starts from it.
 */
export function useLoad<T>(
  ask: (signal: AbortSignal) => Promise<T | ApiError> | null | undefined,
  deps: DependencyList,
  options: { again?: unknown; onValue?: (value: T) => void } = {},
): Loaded<T> {
  const { again } = options;
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- the caller's list, which the same rule checks there
  const asked = useCallback(ask, deps);
  const [turn, setTurn] = useState(0);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  /** The ask in force, so a `set` left over from an older one changes nothing. */
  const latest = useRef<unknown>(null);
  const landed = useEffectEvent((value: T) => options.onValue?.(value));

  useEffect(() => {
    latest.current = asked;
    const stop = new AbortController();
    /** Without a value, what was shown for the same ask stays. */
    const settle = (error: Error | null, answer?: { value: T }) => {
      if (stop.signal.aborted) return;
      setSettled((was) => ({
        ask: asked,
        round: { turn, again },
        value: answer ? answer.value : was?.ask === asked ? was.value : undefined,
        error,
      }));
      if (answer) landed(answer.value);
    };
    const answer = asked(stop.signal);
    if (answer)
      answer.then(
        (value) => (value instanceof ApiError ? settle(value) : settle(null, { value })),
        (error: unknown) => settle(error instanceof Error ? error : new Error(String(error))),
      );
    else settle(null);
    return () => stop.abort();
  }, [asked, turn, again]);

  // Changes only what is shown: an ask still out goes on, and its answer lands after.
  const set: Loaded<T>["set"] = useCallback(
    (next) => {
      if (latest.current !== asked) return;
      setSettled((was) => {
        const mine = was?.ask === asked ? was : null;
        const value =
          typeof next === "function"
            ? (next as (now: T | undefined) => T | undefined)(mine?.value)
            : next;
        return { ask: asked, round: mine?.round ?? null, error: mine?.error ?? null, value };
      });
    },
    [asked],
  );
  const reload = useCallback(() => setTurn((n) => n + 1), []);

  const mine = settled?.ask === asked ? settled : null;
  return {
    value: mine?.value,
    error: mine?.error ?? null,
    loading: mine?.round?.turn !== turn || !Object.is(mine.round.again, again),
    reload,
    set,
  };
}
<<<<<<< HEAD
=======
>>>>>>> ci-look2/base
// measuring run G2
