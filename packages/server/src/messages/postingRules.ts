import {
  broadcastsIn,
  channelPermissions,
  holderGroups,
  holdersInWords,
  isAdministrator,
  isDirect,
  isRoom,
  mayPostInChannel,
  mayUnder,
  slowmodeLeft,
  type Channel,
  type ID,
  type Message,
} from "@ownbase/protocol";
import { HttpError } from "../httpError.js";
import type { Store } from "../store.js";
import type { Poster } from "./posting.js";

/**
 * What a post asks of a conversation, for the rules the workspace and the
 * conversation itself set (K23). Sending, scheduling and every app's post
 * meet them; only the server's own note about a call is not asked.
 */
export interface PostAttempt {
  poster: Poster;
  /** The person, or the app's bot, it is from. */
  userId: ID;
  channel: Channel;
  /** A reply in a thread; with `alsoToChannel`, shown in the channel as well. */
  inThread: boolean;
  /** The thread it replies in, when it does. */
  threadRootId: ID | null;
  alsoToChannel: boolean;
  text: string;
  /**
   * When it goes: `now`, `later` while it is being scheduled, `scheduled`
   * as a scheduled message comes due, or `edit` as its author rewrites it.
   */
  when: "now" | "later" | "scheduled" | "edit";
  /** For an edit, the words it replaces: only what it adds is asked again. */
  before?: string;
}

/** One rule: refuses the attempt with a code and words, or lets it by. */
type PostingRule = (store: Store, attempt: PostAttempt) => void;

/**
 * An announcement channel keeps its own timeline to the people who manage it,
 * workspace admins (K23) and the people of the groups it names (K33).
 * Everyone else still replies in threads, but a reply also sent to the
 * channel is posting in it. An app posts where it was added, as in Slack.
 */
const announcementChannel: PostingRule = (store, attempt) => {
  const { channel, userId, poster } = attempt;
  if (channel.whoCanPost !== "managers") return;
  if (attempt.inThread && !attempt.alsoToChannel) return;
  const member = store.channels.isMember(channel.id, userId);
  if (poster.kind !== "person") {
    if (member) return;
    throw new HttpError(
      403,
      "posting_restricted",
      "Only channel managers, admins and apps added to this channel post here.",
    );
  }
  const groupIds = store.groups.idsOf(userId);
  if (mayPostInChannel(store.people.get(userId) ?? undefined, channel, member, groupIds)) return;
  const who = holdersInWords(
    ["channel managers", "admins"],
    store.groups.handlesOf(channel.postGroups ?? []),
  );
  throw new HttpError(
    403,
    "posting_restricted",
    attempt.inThread
      ? `Only ${who} post here. Send your reply to the thread only.`
      : `Only ${who} post here. You can reply in threads.`,
  );
};

/**
 * @channel and @here, where the workspace keeps them to its owner and admins
 * (K23). An edit that adds one notifies the room as a new message would; one
 * already there, posted while it was allowed, has notified already.
 */
const broadcastMentions: PostingRule = (store, attempt) => {
  if (attempt.poster.kind !== "person") return;
  if (attempt.before !== undefined) {
    const before = broadcastsIn(attempt.before);
    if (![...broadcastsIn(attempt.text)].some((b) => !before.has(b))) return;
  }
  requireBroadcastAllowed(store, attempt.userId, attempt.channel, attempt.text);
};

/**
 * Someone an admin timed out reads but does not post (K24), except in a
 * direct message whose others are all owners or admins, so they can still
 * ask about it. Scheduling is posting later, so it is refused too.
 */
const timedOut: PostingRule = (store, attempt) => {
  if (attempt.poster.kind !== "person") return;
  if (!store.people.timeout(attempt.userId)) return;
  const { channel } = attempt;
  if (isDirect(channel.type)) {
    const others = store.channels.memberIds(channel.id).filter((id) => id !== attempt.userId);
    if (others.length > 0 && others.every((id) => isAdministrator(store.people.get(id)?.role)))
      return;
  }
  throw new HttpError(
    403,
    "timed_out",
    isDirect(channel.type)
      ? "You're timed out, so you can't send messages until it ends. You can still write to owners and admins."
      : "You're timed out, so you can't send messages until it ends. You can still read.",
  );
};

/**
 * Slowmode (K24): someone who does not manage the channel waits between
 * messages in its timeline, and between replies in each thread. A thread
 * keeps a window of its own, as Slack users expect a thread to be its own
 * conversation; a reply also sent to the channel meets the channel's window
 * too. Apps are not slowed, and a scheduled message goes at its time, though
 * it counts for the next one. Fixing a typo adds nothing to the timeline, so
 * an edit does not wait either; the post limit still counts it.
 */
const slowmode: PostingRule = (store, attempt) => {
  const { channel, userId } = attempt;
  const seconds = channel.slowmodeSeconds ?? 0;
  if (seconds === 0 || attempt.poster.kind !== "person" || attempt.when !== "now") return;
  const member = store.channels.isMember(channel.id, userId);
  if (channelPermissions(store.people.get(userId) ?? undefined, channel, member).manage) return;
  const now = Date.now();
  const since = now - seconds * 1000;
  const windows: (ID | null)[] = attempt.inThread ? [attempt.threadRootId] : [null];
  if (attempt.inThread && attempt.alsoToChannel) windows.push(null);
  let last = 0;
  for (const threadRootId of windows) {
    const at = store.messages.lastPostAt({ channelId: channel.id, threadRootId }, userId, since);
    if (at !== null && at > since) last = Math.max(last, at);
  }
  if (last === 0) return;
  const left = Math.max(1, Math.ceil((last + seconds * 1000 - now) / 1000));
  throw new HttpError(
    403,
    "slowmode",
    `Slowmode is on. You can send again in ${slowmodeLeft(left)}.`,
    left,
  );
};

/**
 * Every rule a post meets beyond who may write in the conversation at all,
 * in the order they are asked: a time out first, since nothing else then
 * matters, and slowmode last, since waiting would not help with the others.
 */
const POSTING_RULES: readonly PostingRule[] = [
  timedOut,
  announcementChannel,
  broadcastMentions,
  slowmode,
];

/** Refuses a post that one of the workspace's or the conversation's rules does not allow. */
export function checkPostingRules(store: Store, attempt: PostAttempt): void {
  for (const rule of POSTING_RULES) rule(store, attempt);
}

/**
 * Refuses an edit its author could not make now: none where the conversation
 * is archived, and otherwise the rules a new message there would meet, but
 * slowmode's wait and an @channel the words already had.
 */
export function checkEditRules(store: Store, userId: ID, message: Message, text: string): void {
  const channel = store.channels.get(message.channelId)!;
  if (channel.archived) throw new HttpError(400, "channel_archived");
  checkPostingRules(store, {
    poster: { kind: "person", userId },
    userId,
    channel,
    inThread: message.threadRootId !== null,
    threadRootId: message.threadRootId,
    alsoToChannel: message.broadcast,
    text,
    when: "edit",
    before: message.text,
  });
}

/**
 * Refuses words that notify a whole room from someone the workspace does
 * not let do that, rather than posting them as plain text. In a direct
 * conversation @channel is only words, so it passes. Apps are not asked:
 * the owner and admins choose which apps a workspace has.
 */
function requireBroadcastAllowed(store: Store, userId: ID, channel: Channel, text: string) {
  if (!isRoom(channel.type) || broadcastsIn(text).size === 0) return;
  const role = store.people.get(userId)?.role;
  const permissions = store.settings.get("workspacePermissions");
  if (mayUnder(permissions, "notifyChannel", role, store.groups.idsOf(userId))) return;
  const who = holdersInWords(
    ["owners", "admins"],
    store.groups.handlesOf(holderGroups(permissions.notifyChannel)),
  );
  throw new HttpError(
    403,
    "broadcast_restricted",
    `Only ${who} can notify the whole channel here.`,
  );
}
