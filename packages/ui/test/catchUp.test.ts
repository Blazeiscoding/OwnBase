import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@ownbase/protocol";
import { CatchUpSummary } from "../src/lib/catchUp.js";
import { catchUpContent } from "../src/lib/notificationPreview.js";

const message = (n: number): Message => ({
  id: `M${n}`,
  channelId: "C1",
  userId: "U1",
  text: `message ${n}`,
  threadRootId: null,
  broadcast: false,
  seq: n,
  createdAt: 0,
  editedAt: null,
  nonce: null,
  replyCount: 0,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
});

describe("a catch-up summary", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function summary(stillNews: (m: Message) => boolean = () => true) {
    const shown: string[][] = [];
    const catchUp = new CatchUpSummary({
      stillNews,
      show: (messages) => shown.push(messages.map((m) => m.id)),
    });
    return { catchUp, shown };
  }

  it("shows what was held once the replay has been quiet, oldest first", () => {
    const { catchUp, shown } = summary();
    for (const n of [3, 1, 2]) {
      catchUp.hold(message(n));
      vi.advanceTimersByTime(500);
    }
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(shown).toEqual([["M1", "M2", "M3"]]);
  });

  it("shows at most one summary per interval, then what was held meanwhile together", () => {
    const { catchUp, shown } = summary();
    catchUp.hold(message(1));
    vi.advanceTimersByTime(1_000);
    expect(shown).toHaveLength(1);

    // Two more reconnects soon after.
    catchUp.hold(message(2));
    vi.advanceTimersByTime(10_000);
    catchUp.hold(message(3));
    // Two minutes from the first summary, not from the last reconnect.
    vi.advanceTimersByTime(109_999);
    expect(shown).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([["M1"], ["M2", "M3"]]);
  });
});

describe("what a catch-up summary says", () => {
  it("says how many and where, then who", () => {
    const missed = { count: 7, conversations: 1, channelName: "design", senders: "Sam and Ana" };
    expect(catchUpContent("full", missed)).toEqual({
      title: "7 new messages in #design",
      body: "From Sam and Ana",
    });
    expect(catchUpContent("sender", { ...missed, conversations: 3 })).toEqual({
      title: "7 new messages in 3 conversations",
      body: "From Sam and Ana",
    });
    // A direct message has no name of its own; the body says who.
    expect(catchUpContent("full", { ...missed, channelName: "" }).title).toBe("7 new messages");
  });
});
