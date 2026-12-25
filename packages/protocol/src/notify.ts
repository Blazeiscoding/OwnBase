import {
  effectiveNotifyLevel,
  isDirect,
  type ChannelPrefs,
  type ChannelType,
  type ID,
  type Message,
  type NotifyLevel,
} from "./entities.js";
import { broadcastsIn, plainText, type MentionLabels } from "./format.js";
import { keywordIn } from "./keywords.js";
import { namesUser } from "./messageRules.js";
import { scheduleAllows, type NotifySchedule } from "./notifySchedule.js";

export type NotifyDecision =
  | {
      notify: false;
      reason:
        | "own-message"
        | "blocked"
        | "not-a-member"
        | "muted"
        | "thread-muted"
        | "level"
        | "dnd"
        | "schedule"
        | "not-here";
    }
  | { notify: true; reason: "dm" | "mention" | "thread" | "broadcast" | "all" }
  /** A message with one of this person's keywords (K11), the first it holds. */
  | { notify: true; reason: "keyword"; keyword: string };

/**
 * Everything the notify rule weighs for one message and one person, as plain
 * values. The client reads them from its workspace state and the server from
 * its tables, so the rule itself is the same on both sides.
 */
export interface NotifyInputs {
  /** Who would be notified; null when nobody is signed in. */
  selfId: ID | null;
  /** The user groups this person is in now (J13): mentioning one names them. */
  groupIds: readonly ID[];
  message: Pick<Message, "userId" | "text" | "threadRootId" | "replyTo">;
  /** Whether this person blocked the sender. */
  senderBlocked: boolean;
  /** The conversation's kind, or null when this person is not in it. */
  channelType: ChannelType | null;
  prefs: Pick<ChannelPrefs, "muted" | "notifyLevel" | "notifyChosen"> | undefined;
  notifyDefault: NotifyLevel | null | undefined;
  /** Whether this person muted the thread the message replies in. */
  threadMuted: boolean;
  /**
   * Whether this person follows the thread the message replies in: they
   * started it, replied in it or chose to follow it. Its replies notify at
   * the level of mentions, not only at all.
   */
  threadFollowed: boolean;
  dndUntil: number | null | undefined;
  now: number;
  /**
   * Whether the person is around as the message arrives, rather than
   * catching up on it later. `@here` asks only the people who are around.
   */
  live: boolean;
  /** When this account allows notifications (K12); none allows them always. */
  schedule?: NotifySchedule | null;
  /** The account's zone the schedule is read in; without one, this runtime's. */
  timeZone?: string | null;
  /** This person's keywords (K11): a message holding one notifies as a mention does. */
  keywords?: readonly string[];
}

const snoozed = (dndUntil: number | null | undefined, now: number) =>
  dndUntil != null && dndUntil > now;

/** Whether a message should notify one person. */
export function notifyDecision(inputs: NotifyInputs): NotifyDecision {
  const { selfId, message, now, live } = inputs;
  if (selfId === null || message.userId === selfId) return { notify: false, reason: "own-message" };
  // Someone this account blocked never reaches it, whatever they write (E12).
  if (inputs.senderBlocked) return { notify: false, reason: "blocked" };
  if (inputs.channelType === null) return { notify: false, reason: "not-a-member" };

  const { prefs } = inputs;
  if (prefs?.muted) return { notify: false, reason: "muted" };
  // Its own level, or the account's default where it follows that (v53).
  const level = effectiveNotifyLevel(prefs, inputs.notifyDefault);
  if (level === "nothing") return { notify: false, reason: "level" };

  const named = namesUser(message, selfId, inputs.groupIds);
  const broadcasts = broadcastsIn(message.text);
  // A room-wide mention only reaches a room: in a DM it is just words.
  const isDm = isDirect(inputs.channelType);
  const addressed = named || (!isDm && broadcasts.size > 0);
  const keyword = isDm || named ? null : keywordIn(message.text, inputs.keywords ?? []);

  // A muted thread speaks up only for what is addressed to this account, as
  // its mention badge counts it; in a DM, too, where everything else would.
  if (message.threadRootId !== null && inputs.threadMuted && !addressed) {
    return { notify: false, reason: "thread-muted" };
  }

  // A thread someone follows is their conversation: its replies reach them as
  // a mention would, unless they muted it.
  const followed = message.threadRootId !== null && inputs.threadFollowed && !inputs.threadMuted;

  if (level === "mentions" && !addressed && !isDm && keyword === null && !followed) {
    return { notify: false, reason: "level" };
  }

  // Do Not Disturb wins over everything except the decision to stay silent,
  // which is already settled above.
  if (snoozed(inputs.dndUntil, now)) return { notify: false, reason: "dnd" };
  // Outside the hours it allows, a schedule pauses as Do Not Disturb does.
  if (!scheduleAllows(inputs.schedule, inputs.timeZone, now))
    return { notify: false, reason: "schedule" };

  if (isDm) return { notify: true, reason: "dm" };
  if (named) return { notify: true, reason: "mention" };
  if (keyword !== null) return { notify: true, reason: "keyword", keyword };
  if (followed) return { notify: true, reason: "thread" };
  if (broadcasts.size > 0) {
    // @channel reaches everyone in it; @here only the people who are here.
    if (broadcasts.has("channel") || live) return { notify: true, reason: "broadcast" };
    return { notify: false, reason: "not-here" };
  }
  return { notify: true, reason: "all" };
}

/**
 * Whether a reminder that came due should raise a notification. The person
 * asked for it, so a muted or quiet conversation does not hold it back; Do Not
 * Disturb does, and so do the hours outside its schedule (K12); it waits in
 * Activity.
 */
export function reminderNotifyDecision(
  dndUntil: number | null | undefined,
  now: number,
  schedule?: NotifySchedule | null,
  timeZone?: string | null,
): { notify: false; reason: "dnd" | "schedule" } | { notify: true; reason: "reminder" } {
  if (snoozed(dndUntil, now)) return { notify: false, reason: "dnd" };
  if (!scheduleAllows(schedule, timeZone, now)) return { notify: false, reason: "schedule" };
  return { notify: true, reason: "reminder" };
}

/**
 * What a notification says of a message: its words with mention markup read
 * out by `labels`. A code block's fences are markup, so only what is inside
 * them is kept. A message with no words says what it carries.
 */
export function notificationWords(
  message: Pick<Message, "text" | "files" | "forwardedFrom" | "gif">,
  labels: MentionLabels,
): string {
  const text = plainText(message.text, labels);
  const words = text.replaceAll(/```\n?/g, "");
  if (words.trim()) return words;
  if (text.trim()) return text;
  if (message.gif) return "Sent a GIF";
  const count = message.files.length;
  // A forward with no words of its own carries neither words nor files.
  if (count === 0) return message.forwardedFrom ? "Forwarded a message" : "Sent a message";
  return count === 1 ? "Sent a file" : `Sent ${count} files`;
}

/**
 * How much a message notification shows (IMP-03): the message, only who sent
 * it and where, or nothing but that something arrived, for a screen others
 * can see. A push says what the page's own notification would.
 */
export const NOTIFICATION_PREVIEWS = ["full", "sender", "none"] as const;
export type NotificationPreview = (typeof NOTIFICATION_PREVIEWS)[number];

export function isNotificationPreview(value: unknown): value is NotificationPreview {
  return (NOTIFICATION_PREVIEWS as readonly unknown[]).includes(value);
}

/** What one notification about a message says. */
export interface NotificationWords {
  title: string;
  body: string;
}

export function notificationContent(
  preview: NotificationPreview,
  message: { from: string; channelName?: string; body: string; keyword?: string },
): NotificationWords {
  if (preview === "none") return { title: "New message", body: "Open OwnBase to read it." };
  const where = message.channelName ? ` in #${message.channelName}` : "";
  // The keyword says something of the message, so only the full preview names it.
  if (preview === "full" && message.keyword)
    return { title: `${message.from} mentioned “${message.keyword}”${where}`, body: message.body };
  return {
    title: `${message.from}${where}`,
    body: preview === "full" ? message.body : "New message",
  };
}

/**
 * What a reminder come due says under each choice (E4): that it is one, and
 * then as much of its message as a message's notification would show.
 */
export function reminderContent(
  preview: NotificationPreview,
  message: { from: string; channelName?: string; body: string },
): NotificationWords {
  if (preview === "none") return { title: "Reminder", body: "Open OwnBase to see it." };
  const title = `Reminder: ${message.from}${message.channelName ? ` in #${message.channelName}` : ""}`;
  return { title, body: preview === "full" ? message.body : "About a message" };
}
