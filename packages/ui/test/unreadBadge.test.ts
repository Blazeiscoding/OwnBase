import { describe, expect, it } from "vitest";
import { unreadBadge } from "../src/lib/unreadBadge.js";

describe("what the app's icon shows", () => {
  it("adds every other workspace's mentions, as the rail shows them", () => {
    expect(
      unreadBadge(
        { mentions: 2, unread: true },
        {
          "https://a.example": { mentions: 4, unread: true },
          "https://b.example": { mentions: 0, unread: false },
        },
      ),
    ).toEqual({ count: 6, dot: false });
  });

  it("is a dot when nothing mentions you but something is unread", () => {
    expect(unreadBadge({ mentions: 0, unread: true }, {})).toEqual({ count: 0, dot: true });
    expect(
      unreadBadge(
        { mentions: 0, unread: false },
        { "https://a.example": { mentions: 0, unread: true } },
      ),
    ).toEqual({ count: 0, dot: true });
  });
});
