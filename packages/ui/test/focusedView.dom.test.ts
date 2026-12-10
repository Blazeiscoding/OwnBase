import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FOCUSED_VIEW_KEY,
  focusedElsewhere,
  inOneWindow,
  writeFocusedView,
} from "../src/lib/focusedView.js";

/** Where the focused window of a browser looks, as its other windows read it. */
const account = "http://127.0.0.1:9 U_SAM";
const view = {
  account,
  channelId: "C_GENERAL",
  threadRootId: null,
  channelVisible: true,
  threadVisible: true,
};

/** Web Locks as a browser grants them: one holder per name, `ifAvailable` answered at once. */
function fakeLocks(): LockManager {
  const held = new Set<string>();
  return {
    request: async (
      name: string,
      _options: LockOptions,
      callback: (lock: Lock | null) => Promise<void>,
    ) => {
      // A browser grants a lock later, never inside the call that asks.
      await Promise.resolve();
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name, mode: "exclusive" } as Lock);
      } finally {
        held.delete(name);
      }
    },
    query: async () => ({}),
  } as unknown as LockManager;
}

/** Gives the browser these Web Locks, or none, as a page over plain http has. */
function browserLocks(locks: LockManager | undefined) {
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  localStorage.removeItem(FOCUSED_VIEW_KEY);
  delete (navigator as { locks?: LockManager }).locks;
});

describe("the focused window's record", () => {
  it("is read by other windows of the same account only, while fresh", () => {
    const now = Date.now();
    writeFocusedView(view, "W_OTHER", now);
    expect(focusedElsewhere(account, "W_THIS", now)).toMatchObject({ channelId: "C_GENERAL" });
    expect(focusedElsewhere(account, "W_OTHER", now)).toBeNull();
    expect(focusedElsewhere("http://127.0.0.1:9 U_PRIYA", "W_THIS", now)).toBeNull();
    expect(focusedElsewhere(null, "W_THIS", now)).toBeNull();
    // Left by a window that closed without saying.
    expect(focusedElsewhere(account, "W_THIS", now + 5 * 60_000)).toBeNull();
  });
});

describe("doing something in one window", () => {
  it("does it in one of several windows in the background, and stops it", async () => {
    browserLocks(fakeLocks());
    const stop = vi.fn();
    const start = vi.fn(() => stop);
    const first = inOneWindow(account, "ring", start);
    const second = inOneWindow(account, "ring", start);
    await settle();
    expect(start).toHaveBeenCalledTimes(1);
    second();
    first();
    await settle();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does it in every window where the browser has no locks (plain http)", () => {
    browserLocks(undefined);
    const start = vi.fn(() => () => {});
    inOneWindow(account, "ring", start);
    inOneWindow(account, "ring", start);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
