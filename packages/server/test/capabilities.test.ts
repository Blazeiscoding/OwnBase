import { describe, expect, it } from "vitest";
import { CapabilityMap } from "../src/core/capabilities.js";

/**
 * The short-lived capabilities handed to apps (INT-01): each lives its time,
 * and however many are made, no more than the ceiling are alive at once.
 */
type Entry = { expiresAt: number; n: number };
const entry = (n: number, expiresAt: number): Entry => ({ n, expiresAt });

describe("capabilities handed to apps", () => {
  it("holds each until it expires, and not after", () => {
    const map = new CapabilityMap<Entry>(10);
    map.set("a", entry(1, 1_000), 0);
    expect(map.get("a", 1_000)).toEqual(entry(1, 1_000));
    expect(map.get("a", 1_001)).toBeUndefined();
    expect(map.size).toBe(0);
  });

  it("keeps no more than the ceiling, letting the oldest go first", () => {
    const map = new CapabilityMap<Entry>(3);
    for (let i = 0; i < 5; i++) map.set(`k${i}`, entry(i, 10_000 + i), i);
    expect(map.size).toBe(3);
    expect(map.get("k0", 5)).toBeUndefined();
    expect(map.get("k1", 5)).toBeUndefined();
    expect([2, 3, 4].map((i) => map.get(`k${i}`, 5)?.n)).toEqual([2, 3, 4]);
  });
});
