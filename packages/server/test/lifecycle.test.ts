import { afterEach, describe, expect, it, vi } from "vitest";
import { Lifecycle } from "../src/core/lifecycle.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("the hourly round", () => {
  it("runs once shortly after starting, without holding up the start, then every hour", async () => {
    vi.useFakeTimers();
    const lifecycle = new Lifecycle();
    let rounds = 0;
    lifecycle.hourly(() => rounds++);
    await lifecycle.start();
    expect(rounds).toBe(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(rounds).toBe(1);
    vi.advanceTimersByTime(3600_000);
    expect(rounds).toBe(2);
    lifecycle.close();
  });

  it("runs no round once closing", async () => {
    vi.useFakeTimers();
    const lifecycle = new Lifecycle();
    let rounds = 0;
    lifecycle.hourly(() => rounds++);
    await lifecycle.start();
    lifecycle.close();
    vi.advanceTimersByTime(2 * 3600_000);
    expect(rounds).toBe(0);
  });
});
