import { describe, expect, it } from "vitest";
import {
  notificationContent,
  notifyDecision,
  reminderContent,
  reminderNotifyDecision,
  type NotifyInputs,
} from "../src/notify.js";

const NOW = 1_700_000_000_000;

const inputs = (
  over: Partial<NotifyInputs> = {},
  message: Partial<NotifyInputs["message"]> = {},
): NotifyInputs => ({
  selfId: "me",
  groupIds: [],
  message: { userId: "them", text: "hello", threadRootId: null, replyTo: null, ...message },
  senderBlocked: false,
  channelType: "public",
  prefs: { muted: false, notifyLevel: "all", notifyChosen: true },
  notifyDefault: "mentions",
  threadMuted: false,
  threadFollowed: false,
  dndUntil: null,
  now: NOW,
  live: true,
  ...over,
});

const reason = (over: Partial<NotifyInputs> = {}, message: Partial<NotifyInputs["message"]> = {}) =>
  notifyDecision(inputs(over, message)).reason;

describe("notifyDecision", () => {
  it("never notifies nobody, or the sender of their own message", () => {
    expect(reason({ selfId: null })).toBe("own-message");
    expect(reason({}, { userId: "me" })).toBe("own-message");
  });

  it("stays silent for a blocked sender and outside the conversation", () => {
    expect(reason({ senderBlocked: true }, { text: "<@me>" })).toBe("blocked");
    expect(reason({ channelType: null }, { text: "<@me>" })).toBe("not-a-member");
  });

  it("stays silent in a muted conversation, even for a mention", () => {
    expect(
      reason({ prefs: { muted: true, notifyLevel: "all", notifyChosen: true } }, { text: "<@me>" }),
    ).toBe("muted");
  });

  it("follows the level chosen, or the account's default", () => {
    expect(
      reason(
        { prefs: { muted: false, notifyLevel: "nothing", notifyChosen: true } },
        { text: "<@me>" },
      ),
    ).toBe("level");
    // Not chosen: the default of mentions holds a plain message back.
    expect(reason({ prefs: { muted: false, notifyLevel: "all", notifyChosen: false } })).toBe(
      "level",
    );
    expect(reason({ prefs: undefined, notifyDefault: "all" })).toBe("all");
    expect(reason({ prefs: undefined, notifyDefault: null })).toBe("level");
  });

  it("lets a muted thread speak only for what is addressed to this person", () => {
    expect(reason({ threadMuted: true }, { threadRootId: "root" })).toBe("thread-muted");
    expect(reason({ threadMuted: true }, { threadRootId: "root", text: "<@me>" })).toBe("mention");
  });

  describe("a reply in a thread this person follows", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    const followed = { prefs: quiet, threadFollowed: true };
    const reply = { threadRootId: "root" };

    it("notifies at the level of mentions, and at all", () => {
      expect(notifyDecision(inputs(followed, reply))).toEqual({ notify: true, reason: "thread" });
      expect(reason({ threadFollowed: true }, reply)).toBe("thread");
      // Without following it, the same reply waits for a mention.
      expect(reason({ prefs: quiet }, reply)).toBe("level");
    });

    it("stays quiet when the thread or the conversation is muted, or at nothing", () => {
      expect(reason({ ...followed, threadMuted: true }, reply)).toBe("thread-muted");
      expect(reason({ ...followed, prefs: { ...quiet, muted: true } }, reply)).toBe("muted");
      expect(reason({ ...followed, prefs: { ...quiet, notifyLevel: "nothing" } }, reply)).toBe(
        "level",
      );
    });

    it("never notifies its author of their own reply", () => {
      expect(reason(followed, { ...reply, userId: "me" })).toBe("own-message");
    });

    it("still waits for Do Not Disturb and the schedule's hours", () => {
      expect(reason({ ...followed, dndUntil: NOW + 1 }, reply)).toBe("dnd");
    });

    it("says it is a mention or a keyword when it is one, and rings even for @here later", () => {
      expect(reason(followed, { ...reply, text: "<@me> look" })).toBe("mention");
      expect(reason({ ...followed, keywords: ["deck"] }, { ...reply, text: "the deck" })).toBe(
        "keyword",
      );
      expect(reason({ ...followed, live: false }, { ...reply, text: "<!here>" })).toBe("thread");
    });

    it("means nothing for a message outside a thread", () => {
      expect(reason(followed)).toBe("level");
    });
  });

  it("holds everything back during Do Not Disturb, and lets it through after", () => {
    expect(reason({ dndUntil: NOW + 1 }, { text: "<@me>" })).toBe("dnd");
    expect(reason({ dndUntil: NOW }, { text: "<@me>" })).toBe("mention");
  });

  it("notifies for every message in a direct conversation, whatever the level", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    expect(reason({ channelType: "dm", prefs: quiet })).toBe("dm");
    // A room-wide mention is just words in a DM.
    expect(reason({ channelType: "group_dm", prefs: quiet }, { text: "<!here>" })).toBe("dm");
  });

  it("names a person by mention or by a reply that pings them", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    expect(reason({ prefs: quiet }, { text: "hi <@me>" })).toBe("mention");
    expect(
      reason({ prefs: quiet }, { replyTo: { id: "m", userId: "me", ping: true } as never }),
    ).toBe("mention");
    expect(
      reason({ prefs: quiet }, { replyTo: { id: "m", userId: "me", ping: false } as never }),
    ).toBe("level");
  });

  it("names a person through a group they are in, at the mentions-only level too (J13)", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    const text = "ask <!subteam^G1|@design>";
    expect(reason({ prefs: quiet, groupIds: ["G1"] }, { text })).toBe("mention");
    expect(reason({ prefs: quiet, groupIds: ["G2"] }, { text })).toBe("level");
    expect(reason({ prefs: quiet, groupIds: ["G1"], channelType: null }, { text })).toBe(
      "not-a-member",
    );
    expect(reason({ threadMuted: true, groupIds: ["G1"] }, { text, threadRootId: "root" })).toBe(
      "mention",
    );
  });

  it("rings @channel for everyone, @here only for whoever is around", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    expect(reason({ prefs: quiet, live: false }, { text: "<!channel>" })).toBe("broadcast");
    expect(reason({ prefs: quiet, live: true }, { text: "<!here>" })).toBe("broadcast");
    expect(reason({ prefs: quiet, live: false }, { text: "<!here>" })).toBe("not-here");
  });

  describe("keywords (K11)", () => {
    const quiet = { muted: false, notifyLevel: "mentions" as const, notifyChosen: true };
    const keywords = ["release", "launch day"];

    it("notifies for a keyword as for a mention, naming it", () => {
      expect(
        notifyDecision(inputs({ prefs: quiet, keywords }, { text: "The Release is out" })),
      ).toEqual({
        notify: true,
        reason: "keyword",
        keyword: "release",
      });
      expect(reason({ prefs: quiet, keywords }, { text: "see you on launch day" })).toBe("keyword");
      expect(reason({ prefs: quiet, keywords }, { text: "released" })).toBe("level");
      // At the level of everything it says which keyword it was, too.
      expect(reason({ keywords }, { text: "release" })).toBe("keyword");
    });

    it("does not reach into a muted thread, which only a mention does", () => {
      expect(
        reason(
          { keywords, prefs: quiet, threadMuted: true },
          { text: "release", threadRootId: "r" },
        ),
      ).toBe("thread-muted");
    });
  });
});

describe("reminderNotifyDecision", () => {
  it("waits during Do Not Disturb, and otherwise notifies", () => {
    expect(reminderNotifyDecision(NOW + 1, NOW)).toEqual({ notify: false, reason: "dnd" });
    expect(reminderNotifyDecision(null, NOW)).toEqual({ notify: true, reason: "reminder" });
  });
});

/** How much a message notification shows (IMP-03), on the page and in a push. */
describe("notification previews", () => {
  const message = { from: "Priya Shah", channelName: "design", body: "Launch moves to Friday" };

  it("shows the message, only who sent it, or nothing about it", () => {
    expect(notificationContent("full", message)).toEqual({
      title: "Priya Shah in #design",
      body: "Launch moves to Friday",
    });
    expect(notificationContent("sender", message)).toEqual({
      title: "Priya Shah in #design",
      body: "New message",
    });
    const none = notificationContent("none", message);
    expect(none).toEqual({ title: "New message", body: "Open OwnBase to read it." });
    expect(JSON.stringify(none)).not.toMatch(/Priya|design|Friday/);
  });

  it("says a reminder is one, then as much as a message's notification would", () => {
    expect(reminderContent("full", message)).toEqual({
      title: "Reminder: Priya Shah in #design",
      body: "Launch moves to Friday",
    });
    expect(reminderContent("sender", message).body).toBe("About a message");
    const none = reminderContent("none", message);
    expect(none).toEqual({ title: "Reminder", body: "Open OwnBase to see it." });
    expect(JSON.stringify(none)).not.toMatch(/Priya|design|Friday/);
  });
});
