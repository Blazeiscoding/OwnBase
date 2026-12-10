import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformContext } from "../src/context.js";
import { deviceStore, JOURNAL_PREFIX, LEGACY_PREFIX, OWNER_KEY } from "../src/lib/deviceStore.js";
import { previewFor, useNotificationPreviews } from "../src/lib/notificationPreview.js";
import { webPlatform } from "../src/platform.js";

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const drafts = (text: string) => ({
  kind: "drafts" as const,
  changes: { put: { C1: text }, remove: [] },
  enveloped: false,
});
const journal = () => Object.keys(localStorage).filter((key) => key.startsWith(JOURNAL_PREFIX));
const account = "http://127.0.0.1:9 U1";

describe("device storage ownership and recovery (N02)", () => {
  it("keeps notifications private and sign-ins unreadable during opening failure, then retries in place", async () => {
    const healthy = webPlatform();
    await healthy.storage.mergeRecord!("notification-previews", { [account]: "none" });
    await healthy.storage.set("servers", [
      { url: "http://127.0.0.1:9", token: "synthetic-sign-in" },
    ]);
    const fault = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new Error("opening refused");
    });
    const platform = webPlatform();
    let state!: ReturnType<typeof useNotificationPreviews>;
    function Reader() {
      state = useNotificationPreviews();
      return null;
    }
    render(
      <PlatformContext.Provider value={platform}>
        <Reader />
      </PlatformContext.Provider>,
    );
    await waitFor(() => expect(state.loaded).toBe(true));
    expect(state.unreadable).toBe(true);
    expect(state.error).toBeTruthy();
    expect(previewFor(state, account)).toBe("none");
    await expect(platform.storage.get("servers", { strict: true })).rejects.toThrow(
      "opening refused",
    );
    expect(localStorage.getItem(LEGACY_PREFIX + "servers")).toBeNull();
    fault.mockRestore();
    expect(await platform.storage.get("servers", { strict: true })).toEqual([
      { url: "http://127.0.0.1:9", token: "synthetic-sign-in" },
    ]);
    expect(await platform.storage.get("notification-previews", { strict: true })).toEqual({
      [account]: "none",
    });
  });

  it("rejects an alternative write, keeps its journal and recovers every word after reopening", async () => {
    const healthy = deviceStore();
    await healthy.apply("drafts:k", drafts("before failure"));
    const fault = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new Error("opening refused");
    });
    const recovering = deviceStore();
    await expect(recovering.backend).rejects.toThrow();
    await expect(recovering.apply("drafts:k", drafts("during failure"))).rejects.toThrow();
    expect(journal()).toHaveLength(1);
    expect(localStorage.getItem(LEGACY_PREFIX + "drafts:k")).toBeNull();
    fault.mockRestore();
    expect(JSON.parse((await recovering.read("drafts:k"))!)).toEqual({ C1: "during failure" });
    expect(journal()).toEqual([]);
    await recovering.apply("drafts:k", drafts("after recovery"));
    expect(JSON.parse((await deviceStore().read("drafts:k"))!)).toEqual({ C1: "after recovery" });
  });

  it("refuses migration when ownership cannot be persisted, then retries without losing legacy data", async () => {
    localStorage.setItem(LEGACY_PREFIX + "drafts:k", JSON.stringify({ C1: "legacy words" }));
    const original = Storage.prototype.setItem;
    const fault = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (key === OWNER_KEY) throw new DOMException("Full", "QuotaExceededError");
      return original.call(this, key, value);
    });
    const tab = deviceStore();
    await expect(tab.backend).rejects.toThrow("Full");
    await expect(tab.read("drafts:k")).rejects.toThrow("Full");
    expect(localStorage.getItem(LEGACY_PREFIX + "drafts:k")).toContain("legacy words");
    fault.mockRestore();
    expect(JSON.parse((await tab.read("drafts:k"))!)).toEqual({ C1: "legacy words" });
    expect(localStorage.getItem(OWNER_KEY)).toBe("indexeddb");
  });

  it("reconciles outbox tombstones instead of reviving an already-removed send", async () => {
    const tab = deviceStore();
    const entry = {
      nonce: "n1",
      channelId: "C1",
      threadRootId: null,
      text: "fixture",
      userId: "U1",
      createdAt: 1,
      attachments: [],
      rev: 1,
    };
    await tab.apply("outbox:k", {
      kind: "outbox",
      changes: { put: [entry], remove: [] },
      enveloped: false,
    });
    localStorage.setItem(
      LEGACY_PREFIX + "outbox:k",
      JSON.stringify({ outbox: 2, entries: [], removed: [{ nonce: "n1", rev: 2 }] }),
    );
    const recovered = JSON.parse((await tab.read("outbox:k"))!);
    expect(recovered.entries).toEqual([]);
    expect(recovered.removed).toContainEqual({ nonce: "n1", rev: 2 });
    expect(localStorage.getItem(LEGACY_PREFIX + "outbox:k")).toBeNull();
  });

  it("keeps deduplication for an old unretired journal so a forgotten sign-in stays forgotten", async () => {
    const first = deviceStore({ tab: "old-tab" });
    await first.backend;
    const change = first.apply("servers", { kind: "set", value: ["synthetic sign-in"] });
    const name = journal()[0]!;
    const entry = localStorage.getItem(name)!;
    await change;
    await first.apply("servers", { kind: "set", value: [] });
    localStorage.setItem(name, entry);
    const future = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 40 * 24 * 60 * 60 * 1000);
    const other = deviceStore();
    await other.backend;
    // Emulate a localStorage retirement failure by restoring its same copy.
    localStorage.setItem(name, entry);
    await other.apply("servers", { kind: "set", value: [] });
    expect(await deviceStore().read("servers")).toBe("[]");
    future.mockRestore();
  });
});
