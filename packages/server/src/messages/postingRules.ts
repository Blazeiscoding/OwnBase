import {
  broadcastsIn,
  isRoom,
  mayPostInChannel,
  mayUnder,
  type Channel,
  type ID,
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
  alsoToChannel: boolean;
  text: string;
}

/** One rule: refuses the attempt with a code and words, or lets it by. */
type PostingRule = (store: Store, attempt: PostAttempt) => void;

/**
 * An announcement channel keeps its own timeline to the people who manage it
 * and workspace admins (K23). Everyone else still replies in threads, but a
 * reply also sent to the channel is posting in it. An app posts where it was
 * added, as in Slack.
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
  if (mayPostInChannel(store.people.get(userId) ?? undefined, channel, member)) return;
  throw new HttpError(
    403,
    "posting_restricted",
    attempt.inThread
      ? "Only channel managers and admins post here. Send your reply to the thread only."
      : "Only channel managers and admins post here. You can reply in threads.",
  );
};

/** @channel and @here, where the workspace keeps them to its owner and admins (K23). */
const broadcastMentions: PostingRule = (store, attempt) => {
  if (attempt.poster.kind !== "person") return;
  requireBroadcastAllowed(store, attempt.userId, attempt.channel, attempt.text);
};

/**
 * Every rule a post meets beyond who may write in the conversation at all,
 * in the order they are asked. Further limits on posting, such as slowmode
 * and timeouts (K24), are added here.
 */
const POSTING_RULES: readonly PostingRule[] = [announcementChannel, broadcastMentions];

/** Refuses a post that one of the workspace's or the conversation's rules does not allow. */
export function checkPostingRules(store: Store, attempt: PostAttempt): void {
  for (const rule of POSTING_RULES) rule(store, attempt);
}

/**
 * Refuses words that notify a whole room from someone the workspace does
 * not let do that, rather than posting them as plain text. In a direct
 * conversation @channel is only words, so it passes. Apps are not asked:
 * the owner and admins choose which apps a workspace has.
 */
export function requireBroadcastAllowed(store: Store, userId: ID, channel: Channel, text: string) {
  if (!isRoom(channel.type) || broadcastsIn(text).size === 0) return;
  const role = store.people.get(userId)?.role;
  if (mayUnder(store.settings.get("workspacePermissions"), "notifyChannel", role)) return;
  throw new HttpError(
    403,
    "broadcast_restricted",
    "Only owners and admins can notify the whole channel here.",
  );
}
