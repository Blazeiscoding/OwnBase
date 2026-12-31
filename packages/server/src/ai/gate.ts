import type { ID } from "@ownbase/protocol";
import { HttpError } from "../httpError.js";

/** How many requests may be with the model at once, and how many may wait for it. */
export interface AiGateLimits {
  /** Requests with the model at once, for the whole workspace. */
  running: number;
  /** One person's requests with the model or waiting for it. */
  perPerson: number;
  /** Requests waiting for a turn once `running` are out. */
  waiting: number;
  /** How long a request waits for its turn before it is refused. */
  waitMs: number;
}

interface Waiter {
  start: () => void;
  refuse: (err: unknown) => void;
}

const busy = () =>
  new HttpError(
    503,
    "ai_busy",
    "The workspace's AI is busy with other requests. Try again in a moment.",
    5,
  );

/**
 * Admits requests to the workspace's model (K30) a few at a time. A model
 * often runs on a laptop that answers one or two at once, and each request may
 * keep it for up to 90 seconds, so the rest wait in a short line. Past that
 * line, or after waiting `waitMs`, a request is refused at once rather than
 * left to time out. `admit` returns the release, which the caller runs
 * however the request ends; `run` does that for it.
 */
export function createAiGate(limits: AiGateLimits) {
  let running = 0;
  const line: Waiter[] = [];
  const perPerson = new Map<ID, number>();

  const leave = (userId: ID) => {
    const left = (perPerson.get(userId) ?? 1) - 1;
    if (left > 0) perPerson.set(userId, left);
    else perPerson.delete(userId);
  };

  /** Hands the finished request's turn to the next in line, or gives it back. */
  const finish = () => {
    const next = line.shift();
    if (next) next.start();
    else running--;
  };

  const waitForTurn = (signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        start: () => {
          done();
          resolve();
        },
        refuse: (err) => {
          const at = line.indexOf(waiter);
          if (at >= 0) line.splice(at, 1);
          done();
          reject(err);
        },
      };
      const timer = setTimeout(() => waiter.refuse(busy()), limits.waitMs);
      const onAbort = () => waiter.refuse(signal!.reason);
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      line.push(waiter);
    });

  const admit = async (userId: ID, signal?: AbortSignal): Promise<() => void> => {
    if ((perPerson.get(userId) ?? 0) >= limits.perPerson)
      throw new HttpError(
        429,
        "too_many_requests",
        "Your last request to the workspace's AI is still being answered. Try again when it finishes.",
        1,
      );
    if (running >= limits.running && line.length >= limits.waiting) throw busy();
    signal?.throwIfAborted();
    perPerson.set(userId, (perPerson.get(userId) ?? 0) + 1);
    if (running < limits.running) running++;
    else {
      try {
        // The turn is handed over by `finish`, already counted as running.
        await waitForTurn(signal);
      } catch (err) {
        leave(userId);
        throw err;
      }
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      leave(userId);
      finish();
    };
  };

  /** Runs `task` once admitted, and gives the turn back however it ends. */
  const run = async <T>(userId: ID, signal: AbortSignal | undefined, task: () => Promise<T>) => {
    const release = await admit(userId, signal);
    try {
      return await task();
    } finally {
      release();
    }
  };

  return { admit, run, running: () => running, waiting: () => line.length };
}
