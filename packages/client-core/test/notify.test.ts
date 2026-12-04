import { describe, expect, it } from "vitest";
import type { Channel, Message, User } from "@ownbase/protocol";
import { DEFAULT_WORKSPACE_PERMISSIONS } from "@ownbase/protocol";
import {
  decideNotification,
  decideReminderNotification,
  dueReminderCount,
  isMessageOnScreen,
  notificationBody,
  readableText,
} from "../src/notify.js";
import type { WorkspaceState } from "../src/index.js";

const me: User = {
  id: "U_ME",
  handle: "me",
  displayName: "Me",
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

const them: User = { ...me, id: "U_THEM", handle: "them", displayName: "Them" };

const channel = (type: Channel["type"], id = "C1"): Channel => ({
  id,
  type,
  name: type === "public" || type === "private" ? "general" : "",
  topic: "",
  description: "",
  creatorId: them.id,
  archived: false,
  createdAt: 0,
});

const message = (over: Partial<Message> = {}): Message => ({
  id: "M1",
  channelId: "C1",
  userId: them.id,
  text: "hello there",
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
  previews: [],
  actions: [],
  ...over,
});

function state(over: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    timelineStatus: {},
    friends: [],
    blocked: [],
    keywords: [],
    gettingStartedDone: true,
    serverProtocolVersion: null,
    openReports: null,
    memberNotice: null,
    serverNotices: [],
    status: "online",
    workspaceName: "W",
    workspaceRenamedBy: null,
    workspaceId: null,
    clockSkewMs: null,
    sidebarSections: [],
    notifyDefault: "mentions",
    notifySchedule: null,
    reminders: {},
    channelRemovals: {},
    reactionActivity: { seenAt: 0, unseen: 0, revision: 0 },
    pollChoices: {},
    pollPicks: {},
    accessPolicy: "account_required",
    linkPreviews: true,
    gifs: null,
    ai: null,
    iconVersion: null,
    customEmoji: {},
    emojiAddingAdminsOnly: false,
    workspacePermissions: DEFAULT_WORKSPACE_PERMISSIONS,
    timeout: null,
    userGroups: {},
    scheduledChanges: 0,
    self: me,
    users: { [me.id]: me, [them.id]: them },
    channels: { C1: channel("public") },
    memberships: { C1: 0 },
    repliesRead: { C1: 0 },
    prefs: {
      C1: {
        notifyLevel: "mentions",
        notifyChosen: true,
        muted: false,
        starred: false,
        sectionId: null,
        hiddenSeq: null,
      },
    },
    prefsWrites: {},
    channelLastSeq: {},
    presence: {},
    typing: {},
    lastSeq: 0,
    messages: {},
    messageSeqs: {},
    timelines: {},
    threads: {},
    threadPages: {},
    pending: [],
    saved: {},
    removedHistory: {},
    changedContent: {},
    memberChanges: {},
    threadFollows: {},
    mentionCounts: {},
    drafts: {},
    draftTimes: {},
    huddles: {},
    rings: {},
    huddleNotes: {},
    ringNotice: null,
    ephemerals: {},
    ephemeralsDropped: {},
    modal: null,
    modalsBelow: [],
    commands: [],
    huddle: null,
    huddleEnded: null,
    ...over,
  };
}

describe("a reminder come due", () => {
  it("notifies in a muted conversation, but not during Do Not Disturb", () => {
    const now = 1_000_000;
    const muted = state({
      prefs: {
        C1: {
          notifyLevel: "nothing",
          notifyChosen: true,
          muted: true,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideReminderNotification(muted, now)).toEqual({ notify: true, reason: "reminder" });
    const snoozed = state({ self: { ...me, dndUntil: now + 60_000 } });
    expect(decideReminderNotification(snoozed, now)).toEqual({ notify: false, reason: "dnd" });
    const over = state({ self: { ...me, dndUntil: now - 1 } });
    expect(decideReminderNotification(over, now).notify).toBe(true);
  });

  it("counts those come due in conversations still held", () => {
    const reminder = (messageId: string, channelId: string, dueAt: number | null) => ({
      id: `R_${messageId}`,
      messageId,
      channelId,
      threadRootId: null,
      remindAt: 1,
      dueAt,
    });
    const s = state({
      reminders: {
        M1: reminder("M1", "C1", 5),
        M2: reminder("M2", "C1", null),
        M3: reminder("M3", "C_GONE", 5),
      },
    });
    expect(dueReminderCount(s)).toBe(1);
  });
});

describe("decideNotification", () => {
  it("stays quiet for your own messages", () => {
    const d = decideNotification(state(), message({ userId: me.id }));
    expect(d).toEqual({ notify: false, reason: "own-message" });
  });

  it("stays quiet for someone this account blocked, even in a DM or naming it", () => {
    const blocked = state({ blocked: [them.id], channels: { C1: channel("dm") } });
    const naming = message({ text: `<@${me.id}> are you there?` });
    expect(decideNotification(blocked, naming)).toEqual({ notify: false, reason: "blocked" });
    // Others still reach it, and so do they once unblocked.
    expect(decideNotification(state({ channels: { C1: channel("dm") } }), naming).notify).toBe(
      true,
    );
  });

  it("stays quiet for channels you are not in", () => {
    const d = decideNotification(state({ memberships: {} }), message());
    expect(d).toEqual({ notify: false, reason: "not-a-member" });
  });

  it("at the default level, notifies only on a mention", () => {
    expect(decideNotification(state(), message()).notify).toBe(false);
    const mention = message({ text: `morning <@${me.id}>` });
    expect(decideNotification(state(), mention)).toEqual({ notify: true, reason: "mention" });
  });

  it("counts a reply that notifies you of an answer to your message as a mention", () => {
    const answer = (ping: boolean, userId = me.id) =>
      message({
        text: "agreed",
        replyTo: { id: "M0", userId, text: "thoughts?", fileCount: 0, deleted: false, ping },
      });
    expect(decideNotification(state(), answer(true))).toEqual({ notify: true, reason: "mention" });
    // Told not to notify, or answering someone else, it is an ordinary message.
    expect(decideNotification(state(), answer(false)).notify).toBe(false);
    expect(decideNotification(state(), answer(true, them.id)).notify).toBe(false);
  });

  it("counts a mention of a user group this account is in now as a mention (J13)", () => {
    const group = { id: "G1", handle: "design", name: "Design", description: "" };
    const mention = message({ text: "ask <!subteam^G1|@design>" });
    const inIt = state({ userGroups: { G1: { ...group, memberIds: [me.id] } } });
    const notInIt = state({ userGroups: { G1: { ...group, memberIds: [them.id] } } });
    expect(decideNotification(inIt, mention)).toEqual({ notify: true, reason: "mention" });
    expect(decideNotification(notInIt, mention).notify).toBe(false);
    expect(decideNotification(state(), mention).notify).toBe(false);
  });

  it("notifies on every message when the channel is set to all", () => {
    const s = state({
      prefs: {
        C1: {
          notifyLevel: "all",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideNotification(s, message())).toEqual({ notify: true, reason: "all" });
  });

  it("stays quiet at level nothing, even for a mention", () => {
    const s = state({
      prefs: {
        C1: {
          notifyLevel: "nothing",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    const mention = message({ text: `oi <@${me.id}>` });
    expect(decideNotification(s, mention)).toEqual({ notify: false, reason: "level" });
  });

  it("mute beats every level", () => {
    const s = state({
      prefs: {
        C1: {
          notifyLevel: "all",
          notifyChosen: true,
          muted: true,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideNotification(s, message())).toEqual({ notify: false, reason: "muted" });
  });

  describe("in a muted thread", () => {
    const muted = (over: Partial<WorkspaceState> = {}) =>
      state({
        threadFollows: {
          M0: {
            rootId: "M0",
            channelId: "C1",
            following: false,
            lastReadSeq: 0,
            lastSeq: 1,
            revision: 1,
            muted: true,
          },
        },
        ...over,
      });
    const reply = (over: Partial<Message> = {}) => message({ threadRootId: "M0", ...over });

    it("stays quiet for a reply at level all, and in a DM", () => {
      const all = {
        prefs: {
          C1: {
            notifyLevel: "all" as const,
            notifyChosen: true,
            muted: false,
            starred: false,
            sectionId: null,
            hiddenSeq: null,
          },
        },
      };
      expect(decideNotification(muted(all), reply())).toEqual({
        notify: false,
        reason: "thread-muted",
      });
      expect(decideNotification(muted({ channels: { C1: channel("dm") } }), reply())).toEqual({
        notify: false,
        reason: "thread-muted",
      });
      // The same reply in a thread that is not muted, and a message in the
      // channel itself, still notify.
      expect(decideNotification(state(all), reply()).notify).toBe(true);
      expect(decideNotification(muted(all), message()).notify).toBe(true);
    });

    it("still notifies for a mention, a reply that pings you, and the whole room", () => {
      expect(decideNotification(muted(), reply({ text: `<@${me.id}> look` }))).toEqual({
        notify: true,
        reason: "mention",
      });
      const ping = reply({
        replyTo: {
          id: "M2",
          userId: me.id,
          text: "mine",
          fileCount: 0,
          deleted: false,
          ping: true,
        },
      });
      expect(decideNotification(muted(), ping)).toEqual({ notify: true, reason: "mention" });
      expect(decideNotification(muted(), reply({ text: "<!channel> heads up" }))).toEqual({
        notify: true,
        reason: "broadcast",
      });
    });
  });

  it("notifies on DMs without needing a mention", () => {
    const s = state({ channels: { C1: channel("dm") } });
    expect(decideNotification(s, message())).toEqual({ notify: true, reason: "dm" });
  });

  it("honours Do Not Disturb while it lasts, and stops when it expires", () => {
    const now = 1_000_000;
    const snoozed = state({
      self: { ...me, dndUntil: now + 60_000 },
      channels: { C1: channel("dm") },
    });
    expect(decideNotification(snoozed, message(), { now })).toEqual({
      notify: false,
      reason: "dnd",
    });

    const expired = state({
      self: { ...me, dndUntil: now - 1 },
      channels: { C1: channel("dm") },
    });
    expect(decideNotification(expired, message(), { now }).notify).toBe(true);
  });

  it("follows the account's default where a conversation has no level of its own (v53)", () => {
    const following = {
      notifyLevel: "mentions" as const,
      notifyChosen: false,
      muted: false,
      starred: false,
      sectionId: null,
      hiddenSeq: null,
    };
    const everything = state({ notifyDefault: "all", prefs: { C1: following } });
    expect(decideNotification(everything, message())).toEqual({ notify: true, reason: "all" });
    const quiet = state({ notifyDefault: "nothing", prefs: { C1: following } });
    expect(decideNotification(quiet, message({ text: `<@${me.id}> ping` })).notify).toBe(false);
    // A DM at "nothing" stays quiet too, as Slack's Nothing is.
    const dm = state({
      notifyDefault: "nothing",
      channels: { C1: channel("dm") },
      prefs: { C1: following },
    });
    expect(decideNotification(dm, message()).notify).toBe(false);
  });

  it("keeps a level chosen for one conversation, whatever the default", () => {
    const own = {
      notifyLevel: "all" as const,
      notifyChosen: true,
      muted: false,
      starred: false,
      sectionId: null,
      hiddenSeq: null,
    };
    const s = state({ notifyDefault: "nothing", prefs: { C1: own } });
    expect(decideNotification(s, message())).toEqual({ notify: true, reason: "all" });
  });

  it("notifies for one of this account's keywords at the default level (K11)", () => {
    const hit = message({ text: "The Release is out" });
    expect(decideNotification(state(), hit).notify).toBe(false);
    expect(decideNotification(state({ keywords: ["release"] }), hit)).toEqual({
      notify: true,
      reason: "keyword",
      keyword: "release",
    });
    expect(decideNotification(state({ keywords: ["release"], blocked: [them.id] }), hit)).toEqual({
      notify: false,
      reason: "blocked",
    });
  });

  it("falls back to mentions-only when a channel has no stored preference", () => {
    const s = state({ prefs: {} });
    expect(decideNotification(s, message()).notify).toBe(false);
    expect(decideNotification(s, message({ text: `<@${me.id}> ping` })).notify).toBe(true);
  });
});

describe("notificationBody", () => {
  it("renders mentions as readable names", () => {
    const body = notificationBody(state(), message({ text: `hi <@${me.id}> and <@U_NOBODY>` }));
    expect(body).toBe("hi @Me and @someone");
  });

  it("names the channels a message points to, as Drafts and thread previews show them too", () => {
    const s = state({ channels: { C1: channel("public") } });
    expect(notificationBody(s, message({ text: "see <#C1> and <#C_GONE>" }))).toBe(
      "see #general and #unknown",
    );
    expect(readableText(s, "moved to <#C1>")).toBe("moved to #general");
  });

  it("reads a user group by its handle now, and a gone one by the label it was sent with", () => {
    const s = state({
      userGroups: {
        G1: { id: "G1", handle: "design", name: "Design", description: "", memberIds: [] },
      },
    });
    expect(
      notificationBody(s, message({ text: "<!subteam^G1|@old> and <!subteam^G2|@gone>" })),
    ).toBe("@design and @gone");
  });

  it("reads a labelled link as its label, and an unlabelled one as its address", () => {
    const body = notificationBody(
      state(),
      message({ text: "build <https://ci.example.com/7|#7 failed>, see <https://ci.example.com>" }),
    );
    expect(body).toBe("build #7 failed, see https://ci.example.com");
  });

  it("leaves out a code block's fences and keeps what is inside them", () => {
    const body = notificationBody(
      state(),
      message({ text: "Release checklist:\n```\n[x] Tag the release\n[ ] Announce\n```" }),
    );
    expect(body).toBe("Release checklist:\n[x] Tag the release\n[ ] Announce\n");
    // A message that is nothing but fences still says something.
    expect(notificationBody(state(), message({ text: "```\n```" }))).toBe("```\n```");
  });

  it("describes attachments when there is no text", () => {
    const withFile = message({
      text: "",
      files: [{ id: "F1", name: "a.png", mime: "image/png", size: 1, width: 1, height: 1 }],
    });
    expect(notificationBody(state(), withFile)).toBe("Sent a file");
  });

  it("says a forward with no words of its own forwarded something, not that it sent 0 files", () => {
    const forward = message({
      text: "",
      forwardedFrom: {
        id: "M0",
        channelId: "C1",
        userId: "U_SAM",
        text: "Original",
        files: [],
        createdAt: 0,
        deleted: false,
        hidden: false,
      },
    });
    expect(notificationBody(state(), forward)).toBe("Forwarded a message");
  });
  it("treats @channel as addressed to you, even on a mentions-only channel", () => {
    const s = state({
      prefs: {
        C1: {
          notifyLevel: "mentions",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideNotification(s, message({ text: "<!channel> standup in five" }))).toEqual({
      notify: true,
      reason: "broadcast",
    });
    // Slack's #general-only variant means the same reach here.
    expect(decideNotification(s, message({ text: "<!everyone> fire drill" })).notify).toBe(true);
    // And a message with neither still respects the level.
    expect(decideNotification(s, message({ text: "just chatting" }))).toEqual({
      notify: false,
      reason: "level",
    });
  });

  it("rings for @here only while you are actually here", () => {
    const s = state({
      prefs: {
        C1: {
          notifyLevel: "mentions",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    const here = message({ text: "<!here> anyone free?" });
    expect(decideNotification(s, here, { live: true })).toEqual({
      notify: true,
      reason: "broadcast",
    });
    // Caught up on after a reconnect: you were not here when it was asked.
    expect(decideNotification(s, here, { live: false })).toEqual({
      notify: false,
      reason: "not-here",
    });
    // @channel is not conditional on being around, which is the difference
    // between the two and the reason both exist.
    expect(
      decideNotification(s, message({ text: "<!channel> read this" }), { live: false }).notify,
    ).toBe(true);
  });

  it("still obeys mute and Do Not Disturb when a room is addressed", () => {
    const muted = state({
      prefs: {
        C1: {
          notifyLevel: "all",
          notifyChosen: true,
          muted: true,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideNotification(muted, message({ text: "<!channel> hello" }))).toEqual({
      notify: false,
      reason: "muted",
    });

    const now = 1_000_000;
    const snoozed = state({ self: { ...me, dndUntil: now + 60_000 } });
    expect(decideNotification(snoozed, message({ text: "<!channel> hello" }), { now })).toEqual({
      notify: false,
      reason: "dnd",
    });

    const nothing = state({
      prefs: {
        C1: {
          notifyLevel: "nothing",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    expect(decideNotification(nothing, message({ text: "<!here> hello" }))).toEqual({
      notify: false,
      reason: "level",
    });
  });

  it("ignores a room-wide mention in a direct message, where it means nothing", () => {
    const s = state({
      channels: { C1: channel("dm") },
      prefs: {
        C1: {
          notifyLevel: "mentions",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        },
      },
    });
    // Still notified, because it is a DM — but as a DM, not as a broadcast.
    expect(decideNotification(s, message({ text: "<!here> hi" }))).toEqual({
      notify: true,
      reason: "dm",
    });
  });

  it("reads room-wide mentions out in the notification body", () => {
    const s = state();
    expect(notificationBody(s, message({ text: "<!here> ship it" }))).toBe("@here ship it");
    expect(notificationBody(s, message({ text: "<!everyone> ship it" }))).toBe("@channel ship it");
  });
});

describe("isMessageOnScreen", () => {
  const looking = {
    focused: true,
    channelId: "C1",
    channelVisible: true,
    threadRootId: null,
    threadVisible: false,
  };
  const reply = (over: Partial<Message> = {}) => message({ threadRootId: "ROOT", ...over });

  it("counts a message in the conversation being looked at", () => {
    expect(isMessageOnScreen(message(), looking)).toBe(true);
    // A reply also sent to the channel shows in its timeline.
    expect(isMessageOnScreen(reply({ broadcast: true }), looking)).toBe(true);
  });

  it("does not count a reply in a thread that is not open, though its channel is", () => {
    expect(isMessageOnScreen(reply(), looking)).toBe(false);
    const otherThread = { ...looking, threadRootId: "OTHER", threadVisible: true };
    expect(isMessageOnScreen(reply(), otherThread)).toBe(false);
    const thisThread = { ...looking, threadRootId: "ROOT", threadVisible: true };
    expect(isMessageOnScreen(reply(), thisThread)).toBe(true);
  });

  it("does not count what is covered, in the background, or somewhere else", () => {
    expect(isMessageOnScreen(message(), { ...looking, focused: false })).toBe(false);
    // A phone's side panel over the timeline.
    const panelOver = {
      ...looking,
      channelVisible: false,
      threadRootId: "ROOT",
      threadVisible: true,
    };
    expect(isMessageOnScreen(message(), panelOver)).toBe(false);
    expect(isMessageOnScreen(reply(), panelOver)).toBe(true);
    // A phone's drawer over everything.
    const drawerOver = { ...panelOver, threadVisible: false };
    expect(isMessageOnScreen(reply(), drawerOver)).toBe(false);
    expect(isMessageOnScreen(message({ channelId: "C2" }), looking)).toBe(false);
  });
});
