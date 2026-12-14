import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";
import { BackgroundWork } from "../src/core/background.js";
import { Lifecycle } from "../src/core/lifecycle.js";
import { SoonestTimer } from "../src/core/soonest.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("a timer for the soonest of many times", () => {
  it("waits longer after each failed round, rather than retrying at once, until one succeeds", () => {
    vi.useFakeTimers();
    const lifecycle = new Lifecycle();
    const background = new BackgroundWork({ error: () => {} } as unknown as FastifyBaseLogger);
    // Due a second ago, and stays due while the step that clears it fails.
    const dueAt = Date.now() - 1000;
    let failing = true;
    let rounds = 0;
    let cleared = false;
    const timer = new SoonestTimer({
      lifecycle,
      next: () => (cleared ? null : dueAt),
      due: () =>
        background.maintain("test", () => {
          rounds++;
          if (failing) throw new Error("database or disk is full");
          cleared = true;
        }),
    });
    timer.arm();
    vi.advanceTimersByTime(1000);
    expect(rounds).toBe(1);
    vi.advanceTimersByTime(28_999);
    expect(rounds).toBe(1);
    vi.advanceTimersByTime(1);
    expect(rounds).toBe(2);
    // Arming again because something changed does not cut the wait short.
    timer.arm();
    vi.advanceTimersByTime(59_999);
    expect(rounds).toBe(2);
    vi.advanceTimersByTime(1);
    expect(rounds).toBe(3);
    // The wait stops growing at a few minutes.
    vi.advanceTimersByTime(60 * 60_000);
    expect(rounds).toBeGreaterThan(3);
    expect(rounds).toBeLessThan(20);
    failing = false;
    vi.advanceTimersByTime(5 * 60_000);
    expect(cleared).toBe(true);
    lifecycle.close();
  });

  it("goes back to waiting only for the time due once a round succeeds", () => {
    vi.useFakeTimers();
    const lifecycle = new Lifecycle();
    const background = new BackgroundWork({ error: () => {} } as unknown as FastifyBaseLogger);
    let failing = true;
    let rounds = 0;
    let at = Date.now();
    const timer = new SoonestTimer({
      lifecycle,
      next: () => at,
      due: () =>
        background.maintain("test", () => {
          rounds++;
          if (failing) throw new Error("not yet");
          at = Date.now() + 1000;
        }),
    });
    timer.arm();
    vi.advanceTimersByTime(0);
    expect(rounds).toBe(1);
    failing = false;
    vi.advanceTimersByTime(30_000);
    expect(rounds).toBe(2);
    vi.advanceTimersByTime(1000);
    expect(rounds).toBe(3);
    vi.advanceTimersByTime(1000);
    expect(rounds).toBe(4);
    lifecycle.close();
  });
});
