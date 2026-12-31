import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JOURNAL_PREFIX,
  LEGACY_PREFIX,
  deviceStore,
  type DeviceStore,
  type StoreOp,
} from "../src/lib/deviceStore.js";
import { webPlatform } from "../src/platform.js";

/**
 * The web client's device storage in IndexedDB (F01): each change one
 * transaction every tab waits its turn for, written down first so a page
 * that closes mid-change has it made the next time, and told to other tabs.
 * Each `deviceStore()` here stands for one tab.
 */
beforeEach(() => {
  // A fresh browser profile for each test.
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const draftsOp = (put: Record<string, string>, base?: Record<string, string | null>): StoreOp => ({
  kind: "drafts",
  changes: { put, remove: [], base },
  enveloped: false,
});

async function value(store: DeviceStore, key: string) {
  const raw = await store.read(key);
  return raw === null ? null : JSON.parse(raw);
}

describe("device storage in IndexedDB (F01)", () => {
  it("is used where the browser has it, and keeps nothing in localStorage", async () => {
    const tab = deviceStore();
    expect(await tab.backend).toBe("indexeddb");
    await tab.apply("drafts:k", draftsOp({ C1: "hello" }));
    expect(await value(tab, "drafts:k")).toEqual({ C1: "hello" });
    expect(localStorage.getItem(`${LEGACY_PREFIX}drafts:k`)).toBe(null);
    expect(Object.keys(localStorage).filter((k) => k.startsWith(JOURNAL_PREFIX))).toEqual([]);
  });

  it("keeps both texts when two tabs change one draft from the same text at once", async () => {
    const first = deviceStore();
    const second = deviceStore();
    await Promise.all([first.backend, second.backend]);
    await Promise.all([
      first.apply("drafts:k", draftsOp({ C1: "from the first" }, { C1: null })),
      second.apply("drafts:k", draftsOp({ C1: "from the second" }, { C1: null })),
    ]);
    const stored = (await value(first, "drafts:k")) as { C1: string };
    expect(stored.C1).toContain("from the first");
    expect(stored.C1).toContain("from the second");
  });

  it("keeps no forgotten sign-in in localStorage", async () => {
    const signIn = [{ url: "http://127.0.0.1:9", token: "test-token-not-a-credential" }];
    localStorage.setItem(`${LEGACY_PREFIX}servers`, JSON.stringify(signIn));
    const tab = deviceStore();
    expect(await value(tab, "servers")).toEqual(signIn);
    await tab.apply("servers", { kind: "set", value: [] });
    expect(await value(deviceStore(), "servers")).toEqual([]);
    expect(JSON.stringify({ ...localStorage })).not.toContain("test-token-not-a-credential");
  });

  it("makes a change the next time when the page closed before it was stored", async () => {
    // What a page that closed mid-change leaves: the change written down, and
    // its transaction never run.
    localStorage.setItem(
      `${JOURNAL_PREFIX}gone:1`,
      JSON.stringify({
        key: "drafts:k",
        op: draftsOp({ C1: "typed as it closed" }),
        at: 1,
        seq: 1,
      }),
    );
    localStorage.setItem(
      `${JOURNAL_PREFIX}gone:2`,
      JSON.stringify({ key: "drafts:k", op: draftsOp({ C2: "and this" }), at: 1, seq: 2 }),
    );
    const next = deviceStore();
    expect(await value(next, "drafts:k")).toEqual({ C1: "typed as it closed", C2: "and this" });
    expect(Object.keys(localStorage).filter((k) => k.startsWith(JOURNAL_PREFIX))).toEqual([]);
    // Made again, as two tabs starting together might: nothing changes.
    localStorage.setItem(
      `${JOURNAL_PREFIX}gone:1`,
      JSON.stringify({
        key: "drafts:k",
        op: draftsOp({ C1: "typed as it closed" }),
        at: 1,
        seq: 1,
      }),
    );
    expect(await value(deviceStore(), "drafts:k")).toEqual({
      C1: "typed as it closed",
      C2: "and this",
    });
  });

  it("never makes a change again over a newer one, when another tab finds it still written down", async () => {
    const tab = deviceStore();
    await tab.backend;
    // What a tab starting meanwhile could find: the first change written
    // down, its transaction not yet finished.
    let found: [string, string][] = [];
    const first = tab.apply("servers", { kind: "set", value: ["a sign-in"] });
    found = Object.keys(localStorage)
      .filter((name) => name.startsWith(JOURNAL_PREFIX))
      .map((name) => [name, localStorage.getItem(name)!]);
    await first;
    // Forgotten since, in the same tab.
    await tab.apply("servers", { kind: "set", value: [] });
    for (const [name, entry] of found) localStorage.setItem(name, entry);

    const starting = deviceStore();
    expect(await value(starting, "servers")).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith(JOURNAL_PREFIX))).toEqual([]);
  });

  it("tells other tabs what was stored, and not the tab that stored it", async () => {
    const first = deviceStore();
    const second = deviceStore();
    await Promise.all([first.backend, second.backend]);
    const heardFirst = vi.fn();
    const heardSecond = vi.fn();
    first.watch("drafts:k", heardFirst);
    second.watch("drafts:k", heardSecond);
    await first.apply("drafts:k", draftsOp({ C1: "hello" }));
    await vi.waitFor(() => expect(heardSecond).toHaveBeenCalledWith({ C1: "hello" }));
    expect(heardFirst).not.toHaveBeenCalled();
  });
});

describe("the web platform over device storage (F01)", () => {
  it("keeps every address two tabs approve at once (Q02)", async () => {
    const first = webPlatform();
    const second = webPlatform();
    const home = "http://192.168.1.20:8543";
    await first.storage.initialize!("trust", { version: 1, addresses: [home] });
    const [fromFirst, fromSecond] = await Promise.all([
      first.storage.trustAddress!("trust", "https://rocket-team.trycloudflare.com"),
      second.storage.trustAddress!("trust", "http://192.168.1.21:8543"),
    ]);
    const all = [home, "https://rocket-team.trycloudflare.com", "http://192.168.1.21:8543"];
    expect(await first.storage.get("trust")).toEqual({
      version: 1,
      addresses: expect.arrayContaining(all),
    });
    // Each is told what was stored once its own was added.
    expect(fromFirst).toEqual(expect.arrayContaining([home, all[1]]));
    expect(fromSecond).toEqual(expect.arrayContaining([home, all[2]]));
  });

  it("asks the browser to keep its storage once a send waits in the outbox, not before", async () => {
    const manager = { persisted: vi.fn(async () => false), persist: vi.fn(async () => true) };
    Object.defineProperty(navigator, "storage", { value: manager, configurable: true });
    try {
      const tab = webPlatform();
      await tab.storage.get("outbox:k");
      await tab.storage.mergeOutbox!(
        "outbox:k",
        { put: [], remove: [{ nonce: "n1", rev: 1 }] },
        true,
      );
      expect(manager.persist).not.toHaveBeenCalled();
      const waiting = {
        nonce: "n2",
        rev: 2,
        channelId: "C1",
        threadRootId: null,
        broadcast: false,
        text: "written on the train",
        userId: "U1",
        createdAt: 2,
        attachments: [],
      };
      await tab.storage.mergeOutbox!("outbox:k", { put: [waiting], remove: [] }, true);
      await vi.waitFor(() => expect(manager.persist).toHaveBeenCalledTimes(1));
    } finally {
      delete (navigator as { storage?: unknown }).storage;
    }
  });

  describe("saved sign-ins over plain http, with no navigator.locks", () => {
    const signIn = (port: number, workspaceName: string) => ({
      url: `http://192.168.1.20:${port}`,
      token: `${port}-not-a-credential`,
      workspaceName,
      handle: "sam",
      lastUsedAt: port,
    });
    const rocket = signIn(8543, "Rocket Team");
    const design = signIn(8544, "Design Guild");
    const third = signIn(8545, "Third Place");

    it("keeps every sign-in two tabs make at once", async () => {
      const first = webPlatform();
      const second = webPlatform();
      await first.storage.set("servers", [rocket]);
      const [fromFirst, fromSecond] = await Promise.all([
        first.storage.changeSignIns!("servers", { kind: "use", server: design, held: false }),
        second.storage.changeSignIns!("servers", { kind: "use", server: third, held: false }),
      ]);
      const stored = (await first.storage.get<(typeof rocket)[]>("servers"))!;
      expect(stored.map((s) => s.url).sort()).toEqual([rocket.url, design.url, third.url]);
      // Each is told what was stored once its own change was made.
      expect(fromFirst!.map((s) => s.url)).toContain(design.url);
      expect(fromSecond!.map((s) => s.url)).toContain(third.url);
    });
  });
});

describe("without IndexedDB (F01)", () => {
  it("reports a timed-out opening instead of choosing an empty alternative", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // Opened, and never answered.
      vi.spyOn(indexedDB, "open").mockReturnValue({} as IDBOpenDBRequest);
      const tab = deviceStore();
      const chosen = expect(tab.backend).rejects.toThrow("did not open");
      await vi.advanceTimersByTimeAsync(5_000);
      await chosen;
      expect(localStorage.getItem(`${LEGACY_PREFIX}drafts:k`)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
