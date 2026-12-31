import { describe, expect, it, vi } from "vitest";
import { keepLocalDataOnce } from "../src/lib/deviceStore.js";

/** A browser's storage manager, kept already or not. */
function storage(kept: boolean) {
  return { persisted: vi.fn(async () => kept), persist: vi.fn(async () => true) };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("asking the browser to keep local data", () => {
  it("asks once a page, however many sends wait", async () => {
    const manager = storage(false);
    const keep = keepLocalDataOnce(manager);
    expect(manager.persist).not.toHaveBeenCalled();
    keep();
    keep();
    await settled();
    keep();
    await settled();
    expect(manager.persist).toHaveBeenCalledTimes(1);
  });

  it("does not ask where the browser keeps it already", async () => {
    const manager = storage(true);
    keepLocalDataOnce(manager)();
    await settled();
    expect(manager.persisted).toHaveBeenCalledTimes(1);
    expect(manager.persist).not.toHaveBeenCalled();
  });

  it("does nothing in a browser without it, or when the browser refuses", async () => {
    expect(() => keepLocalDataOnce(undefined)()).not.toThrow();
    expect(() => keepLocalDataOnce({} as StorageManager)()).not.toThrow();
    const refusing = {
      persisted: vi.fn(async () => false),
      persist: vi.fn(() => Promise.reject(new Error("refused"))),
    };
    keepLocalDataOnce(refusing)();
    await settled();
    expect(refusing.persist).toHaveBeenCalledTimes(1);
  });
});
