import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_WORK } from "../src/localWork.js";
import {
  WorkspaceClient,
  applyOutboxChanges,
  readStoredOutbox,
  type StoredOutbox,
} from "../src/index.js";
import {
  OUTBOX_TOMBSTONES_KEPT,
  emptyOutbox,
  mergeOutbox,
  outboxRevision,
  type StoredOutboxEntry,
} from "../src/outbox.js";
import { endpoints, SEND_RETRY_WINDOW_MS } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * The outbox every window on one account writes. Each writes only its own
 * changes, and the merge decides per send: a send taken out stays out, and
 * the newer of two versions of a send is kept.
 */
function entry(nonce: string, rev: number, extra: Partial<StoredOutboxEntry> = {}) {
  return {
    nonce,
    channelId: "C1",
    threadRootId: null,
    text: `text of ${nonce}`,
    userId: "U1",
    createdAt: 1,
    attachments: [],
    rev,
    ...extra,
  } satisfies StoredOutboxEntry;
}

const nonces = (outbox: StoredOutbox) => outbox.entries.map((e) => e.nonce);

describe("merging one window's changes into the stored outbox", () => {
  it("keeps what every window put, whichever wrote last", () => {
    let stored = emptyOutbox();
    stored = mergeOutbox(stored, { put: [entry("A", 10)], remove: [] });
    stored = mergeOutbox(stored, { put: [entry("B", 11)], remove: [] });
    expect(nonces(stored)).toEqual(["A", "B"]);
  });

  it("never puts back a send another window took out, however it comes back", () => {
    // Two windows restored A. One discards it; the other, still holding A,
    // writes everything it holds when it sends B.
    let stored = mergeOutbox(emptyOutbox(), { put: [entry("A", 0)], remove: [] });
    stored = mergeOutbox(stored, { put: [], remove: [{ nonce: "A", rev: 20 }] });
    stored = mergeOutbox(stored, { put: [entry("A", 0), entry("B", 30)], remove: [] });
    expect(nonces(stored)).toEqual(["B"]);
    // Not even a newer version of it: a nonce once delivered or discarded is done.
    stored = mergeOutbox(stored, { put: [entry("A", 40)], remove: [] });
    expect(nonces(stored)).toEqual(["B"]);
    expect(stored.removed).toEqual([{ nonce: "A", rev: 20 }]);
  });

  it("keeps a refusal against an older copy, and lets a newer Retry replace it", () => {
    const refused = entry("A", 20, { refusal: "This conversation is archived." });
    let stored = mergeOutbox(emptyOutbox(), { put: [refused], remove: [] });
    stored = mergeOutbox(stored, { put: [entry("A", 10)], remove: [] });
    expect(stored.entries).toEqual([refused]);
    // The same revision again changes nothing either.
    stored = mergeOutbox(stored, { put: [entry("A", 20)], remove: [] });
    expect(stored.entries).toEqual([refused]);

    stored = mergeOutbox(stored, { put: [entry("A", 30)], remove: [] });
    expect(stored.entries).toEqual([entry("A", 30)]);
  });
});

describe("letting tombstones go", () => {
  const DAY = 24 * 3600_000;
  const now = Date.UTC(2026, 8, 30);
  const at = (ms: number) => outboxRevision(0, ms);
  /** `count` removals of other sends, one millisecond apart from `from`. */
  const removals = (count: number, from: number) =>
    Array.from({ length: count }, (_, i) => ({ nonce: `N${i}`, rev: at(from + i) }));

  it("never puts back a send whose tombstone was let go, however many removals later", () => {
    // A taken out long ago, then more than the minimum of newer removals.
    const long = now - SEND_RETRY_WINDOW_MS - 10 * DAY;
    let stored = mergeOutbox(emptyOutbox(), { put: [entry("A", at(long))], remove: [] }, long);
    stored = mergeOutbox(stored, { put: [], remove: [{ nonce: "A", rev: at(long) + 1 }] }, long);
    stored = mergeOutbox(
      stored,
      { put: [], remove: removals(OUTBOX_TOMBSTONES_KEPT, long + 1000) },
      now,
    );
    expect(stored.removed.some((r) => r.nonce === "A")).toBe(false);

    // A window that has not caught up since writes what it holds.
    stored = mergeOutbox(
      stored,
      { put: [entry("A", at(long)), entry("B", at(now))], remove: [] },
      now,
    );
    expect(nonces(stored)).toEqual(["B"]);
    // A floor stands in for the tombstone let go.
    expect(stored.compactedThrough).toBe(at(long) + 1);
  });

  it("keeps every tombstone written within the retry window, however many", () => {
    const recent = removals(OUTBOX_TOMBSTONES_KEPT + 100, now - DAY);
    const stored = mergeOutbox(emptyOutbox(), { put: [], remove: recent }, now);
    expect(stored.removed).toHaveLength(OUTBOX_TOMBSTONES_KEPT + 100);
    expect(stored.compactedThrough).toBeUndefined();
    // Nor is one of them let go just for being past the minimum later on,
    // until it is older than the window.
    const later = mergeOutbox(
      stored,
      { put: [], remove: [] },
      now + SEND_RETRY_WINDOW_MS - 2 * DAY,
    );
    expect(later.removed).toHaveLength(OUTBOX_TOMBSTONES_KEPT + 100);
    const past = mergeOutbox(stored, { put: [], remove: [] }, now + SEND_RETRY_WINDOW_MS);
    expect(past.removed).toHaveLength(OUTBOX_TOMBSTONES_KEPT);
    expect(past.compactedThrough).toBe(recent[99]!.rev);
  });
});

describe("reading what is stored", () => {
  it("reads the list an earlier version wrote as the oldest revision", () => {
    const { rev: _rev, ...legacy } = entry("A", 0);
    expect(readStoredOutbox([legacy])).toEqual({
      outbox: 2,
      entries: [entry("A", 0)],
      removed: [],
    });
    // A newer write of the same send wins over it.
    const upgraded = mergeOutbox(readStoredOutbox([legacy])!, { put: [entry("A", 5)], remove: [] });
    expect(upgraded.entries).toEqual([entry("A", 5)]);
  });

  it("replaces an unreadable value instead of refusing every later write", () => {
    const { value, outbox } = applyOutboxChanges(
      { version: 1, value: "garbage" },
      { put: [entry("A", 1)], remove: [] },
      true,
    );
    expect(value).toEqual({ version: 1, value: outbox });
    expect(nonces(outbox)).toEqual(["A"]);
  });
});

function signedIn() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: {
      id: "U1",
      handle: "sam",
      displayName: "Sam",
      role: "member",
      canInvite: true,
      statusText: "",
      statusEmoji: "",
      isBot: false,
      deactivated: false,
      dndUntil: null,
      createdAt: 0,
    },
    status: "online",
  });
  return client;
}

describe("an outbox put back after a restart", () => {
  afterEach(() => vi.restoreAllMocks());

  it("sends each conversation's in the order written, one at a time", async () => {
    const client = signedIn();
    const answers: { text: string; answer: () => void }[] = [];
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementation(
      ({ body }) =>
        new Promise((resolve) => {
          answers.push({ text: body.text, answer: () => resolve({ message: {} as never }) });
        }),
    );
    const sending = () => answers.map((a) => a.text);
    const answer = async (text: string) => {
      answers.find((a) => a.text === text)!.answer();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    const now = Date.now();
    client[LOCAL_WORK].restoreOutbox([
      entry("B", 1, { text: "second", createdAt: now - 2000 }),
      entry("C", 1, { text: "third", createdAt: now - 1000 }),
      entry("A", 1, { text: "first", createdAt: now - 3000 }),
      entry("D", 1, { text: "elsewhere", channelId: "C2", createdAt: now - 1500 }),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Another conversation does not wait for this one.
    expect(sending()).toEqual(["first", "elsewhere"]);
    await answer("first");
    expect(sending()).toEqual(["first", "elsewhere", "second"]);
    await answer("second");
    expect(sending()).toEqual(["first", "elsewhere", "second", "third"]);
    client.destroy();
  });
});

describe("a refusal another window was given", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stops this window's send and waits for Retry, whatever this window then hears", async () => {
    const client = signedIn();
    let fail = () => {};
    const sendMessage = spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new TypeError("Failed to fetch"));
        }),
    );
    client.send("C1", "sent from two windows");
    const nonce = client.state.pending[0]!.nonce;

    client[LOCAL_WORK].adoptRefusal(nonce, "This conversation is archived.");
    // This window's own attempt then fails for want of a connection; that
    // says nothing new about the refusal.
    fail();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.state.pending[0]).toMatchObject({
      failed: true,
      refused: true,
      failureReason: "This conversation is archived.",
    });
    expect(client[LOCAL_WORK].outboxSnapshot()[0]!.refusal).toBe("This conversation is archived.");

    // Only the author's Retry sends it again.
    client.retrySend(nonce);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(client.state.pending[0]).toMatchObject({ failed: false, refused: false });
    client.destroy();
  });

  it("is not sent when it arrives while this window's files are still uploading", async () => {
    const client = signedIn();
    let uploaded = () => {};
    vi.spyOn(client.api, "uploadFile").mockImplementation(
      () =>
        new Promise((resolve) => {
          uploaded = () => resolve({ file: { id: "F1" } as never });
        }),
    );
    const sendMessage = spyOnEndpoint(client.api, endpoints.sendMessage);
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    client.send("C1", "with a file", { files: [new File(["x"], "x.txt", { type: "text/plain" })] });
    const nonce = client.state.pending[0]!.nonce;

    client[LOCAL_WORK].adoptRefusal(nonce, "This conversation is archived.");
    uploaded();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(client.state.pending[0]).toMatchObject({ failed: true, refused: true });
    client.destroy();
  });
});
