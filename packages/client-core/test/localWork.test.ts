import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalLedger } from "../src/localWork.js";

describe("a send waiting to be kept on the device", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("hears what became of it, once", async () => {
    const ledger = new LocalLedger();
    ledger.keep();
    const kept = ledger.whenKept("n1");
    expect(ledger.waitingNonces()).toEqual(["n1"]);
    ledger.settle("n1", "stored");
    ledger.settle("n1", "unsaved");
    await expect(kept).resolves.toBe("stored");
    expect(ledger.waitingNonces()).toEqual([]);
  });

  it("is told it was not kept when the last keeper stops, or when it waited too long", async () => {
    const ledger = new LocalLedger();
    const stop = ledger.keep();
    const orphaned = ledger.whenKept("n1");
    stop();
    await expect(orphaned).resolves.toBe("unsaved");

    ledger.keep();
    const slow = ledger.whenKept("n2", 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(slow).resolves.toBe("unsaved");
  });
});
