import { describe, expect, it, vi } from "vitest";
import type { EventEnvelope, Message } from "@ownbase/protocol";
import { createBatchingStore } from "../src/batchingStore.js";
import {
  forgetUnlisted,
  reduceMessages,
  windowTimeline,
  type MessageCache,
  type MessageEvent,
  type OwnedRecords,
} from "../src/messageCache.js";

function message(id: string, channelId: string, extra: Partial<Message> = {}): Message {
  return {
    id,
    channelId,
    userId: "U1",
    text: `text of ${id}`,
    threadRootId: null,
    broadcast: false,
    seq: 1,
    createdAt: 0,
    editedAt: null,
    nonce: null,
    replyCount: 0,
    reactions: [],
    files: [],
    pinned: false,
    actions: [],
    previews: [],
    ...extra,
  };
}

/** Two channels with a full timeline each, a thread, and a message quoting another. */
function held(): MessageCache {
  const messages: Record<string, Message> = {};
  const messageSeqs: Record<string, number> = {};
  const timelines: MessageCache["timelines"] = {};
  let seq = 1;
  for (const channelId of ["CA", "CB"]) {
    const ids: string[] = [];
    for (let i = 0; i < 300; i++) {
      const id = `M${channelId}${String(i).padStart(4, "0")}`;
      messages[id] = message(id, channelId, { seq });
      messageSeqs[id] = seq++;
      ids.push(id);
    }
    timelines[channelId] = { ids, loaded: true, hasMore: true, hasMoreNewer: false };
  }
  const quoting = "MCA0299";
  messages[quoting] = message(quoting, "CA", {
    replyTo: {
      id: "MCB0010",
      userId: "U1",
      text: "text of MCB0010",
      fileCount: 0,
      deleted: false,
      ping: false,
    },
  });
  return {
    messages,
    messageSeqs,
    timelines,
    threads: { MCA0100: ["RCA0001"] },
    threadPages: {
      MCA0100: {
        channelId: "CA",
        rootGone: false,
        hasMoreOlder: false,
        hasMoreNewer: false,
        loading: false,
        loaded: true,
        error: null,
      },
    },
  };
}

/** A burst like a reconnect's catch-up: arrivals, a reply, edits, reactions, pins and a delete. */
function burst(from: number): (EventEnvelope & { event: MessageEvent })[] {
  const out: (EventEnvelope & { event: MessageEvent })[] = [];
  let seq = from;
  for (let i = 0; i < 40; i++) {
    const channelId = i % 2 ? "CB" : "CA";
    out.push({
      seq: seq++,
      event: { type: "message.created", message: message(`N${channelId}${i}`, channelId) },
    });
  }
  out.push({
    seq: seq++,
    event: {
      type: "message.created",
      message: message("RCA0002", "CA", { threadRootId: "MCA0100" }),
    },
  });
  out.push({
    seq: seq++,
    event: {
      type: "message.updated",
      message: message("MCB0010", "CB", { text: "edited", editedAt: 5 }),
    },
  });
  out.push({
    seq: seq++,
    event: {
      type: "reaction.added",
      messageId: "MCB0020",
      channelId: "CB",
      emoji: "tada",
      userId: "U2",
    },
  });
  out.push({
    seq: seq++,
    event: { type: "pin.added", messageId: "MCB0021", channelId: "CB", userId: "U2" },
  } as EventEnvelope & { event: MessageEvent });
  out.push({
    seq: seq++,
    event: { type: "message.deleted", messageId: "MCB0022", channelId: "CB", threadRootId: null },
  } as EventEnvelope & { event: MessageEvent });
  return out;
}

function live(
  cache: MessageCache,
  envelope: EventEnvelope & { event: MessageEvent },
  owned?: OwnedRecords,
): MessageCache {
  const next = reduceMessages(cache, envelope, true, owned);
  return envelope.event.type === "message.created"
    ? windowTimeline(next, envelope.event.message.channelId, "oldest", owned)
    : next;
}

describe("applying a burst of message events", () => {
  it("ends the same whether each event copies what it changes or the burst writes into its own copies", () => {
    const events = burst(10_000);
    let oneByOne = held();
    for (const envelope of events) oneByOne = live(oneByOne, envelope);
    let together = held();
    const owned: OwnedRecords = new WeakSet();
    for (const envelope of events) together = live(together, envelope, owned);
    expect(together).toEqual(oneByOne);
    expect(together.messages["MCA0299"]?.replyTo?.text).toBe("edited");
    expect(together.messages["MCB0020"]?.reactions).toEqual([{ emoji: "tada", userIds: ["U2"] }]);
    expect(together.messages["MCB0022"]).toBeUndefined();
    expect(together.threads["MCA0100"]).toEqual(["RCA0001", "RCA0002"]);
    expect(together.timelines["CA"]?.ids).toHaveLength(300);
  });

  it("leaves the state it started from as it was", () => {
    const start = held();
    const before = structuredClone(start);
    const owned: OwnedRecords = new WeakSet();
    let cache = start;
    for (const envelope of burst(10_000)) cache = live(cache, envelope, owned);
    expect(start).toEqual(before);
    expect(cache.messages).not.toBe(start.messages);
  });

  it("copies the held messages once for the burst, not once per event", () => {
    const owned: OwnedRecords = new WeakSet();
    let cache = held();
    const copies = new Set<object>();
    for (const envelope of burst(10_000)) {
      cache = live(cache, envelope, owned);
      copies.add(cache.messages);
    }
    expect(copies.size).toBe(1);
  });
});

describe("letting go of messages no list names", () => {
  it("keeps one still listed elsewhere and drops the rest, a few or many at once", () => {
    const cache = held();
    const both = {
      ...cache,
      threads: { ...cache.threads, MCA0100: ["RCA0001", "MCA0005"] },
    };
    const few = ["MCA0005", "MCA0006"];
    const many = Array.from({ length: 20 }, (_, i) => `MCA${String(i).padStart(4, "0")}`);
    for (const ids of [few, many]) {
      const unlisted = {
        ...both,
        timelines: {
          ...both.timelines,
          CA: { ...both.timelines["CA"]!, ids: both.timelines["CA"]!.ids.slice(20) },
        },
      };
      const next = forgetUnlisted(unlisted, ids);
      expect(next.messages["MCA0005"]).toBeDefined();
      expect(next.messages["MCA0006"]).toBeUndefined();
      expect(next.messageSeqs["MCA0006"]).toBeUndefined();
      expect(unlisted.messages["MCA0006"]).toBeDefined();
    }
  });
});

describe("a held store's own records", () => {
  it("offers a set only while listeners are held, and a new one each hold", () => {
    vi.useFakeTimers();
    try {
      const store = createBatchingStore(() => ({ n: 0 }));
      expect(store.heldRecords()).toBeUndefined();
      store.beginBatch();
      const first = store.heldRecords();
      expect(first).toBeInstanceOf(WeakSet);
      store.endBatch();
      expect(store.heldRecords()).toBeUndefined();
      store.beginBatch(1000);
      expect(store.heldRecords()).not.toBe(first);
      vi.advanceTimersByTime(1000);
      expect(store.heldRecords()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
