import { endpoints } from "@ownbase/protocol";
import type { ChannelPrefs, ID, Message, ThreadFollow } from "@ownbase/protocol";
import type { ApiError } from "./transport.js";
import { failureOf } from "./answers.js";
import { blockedPartner, isThreadUnread, isUnread } from "./selectors.js";
import { isMessageRead } from "./selectors.js";

/**
 * Whether this account closed a direct conversation (`ChannelPrefs.hiddenSeq`)
 * and nothing has been said in it since.
 */
export function isClosed(prefs: ChannelPrefs | undefined, lastSeq: number | undefined): boolean {
  const at = prefs?.hiddenSeq;
  return at !== null && at !== undefined && (lastSeq ?? 0) <= at;
}

/**
 * Whether an unread conversation asks for attention from elsewhere: not the
 * one on screen, not muted, not archived, not a direct conversation closed
 * with nothing said since, and not a DM with someone blocked. Badges, the
 * window's title and the phone's buttons count these; rows in the sidebar
 * still show muted unread conversations, quietly. The server's
 * `unreadSummary` holds the same rule in SQL for this account's other
 * devices, and test/waiting.test.ts runs both on the same cases.
 */
export function waitsForAttention(
  state: Pick<
    WorkspaceState,
    "memberships" | "channelLastSeq" | "prefs" | "channels" | "self" | "blocked"
  >,
  channelId: ID,
  activeChannelId: ID | null,
): boolean {
  return (
    channelId !== activeChannelId &&
    !state.prefs[channelId]?.muted &&
    !state.channels[channelId]?.archived &&
    !isClosed(state.prefs[channelId], state.channelLastSeq[channelId]) &&
    !blockedPartner(state.channels[channelId], state.self?.id, state.blocked) &&
    isUnread(state, channelId)
  );
}
import type { WorkspaceClient } from "./workspace.js";
import type { WorkspaceState } from "./workspaceState.js";

/** How many pages of mentions marking everything read looks through at most. */
const MENTION_PAGES = 10;

/** What Mark all read reads, as Activity and Shift+Esc both count it. */
export interface Unread {
  /** Conversations with something unread, or an unread mention in a thread of theirs. */
  channels: ID[];
  /** Followed threads with an unread reply. */
  threads: ThreadFollow[];
  /** Notes that someone removed this account from a channel, not yet read. */
  removals: ID[];
  /** How many Reactions entries are new (K13). */
  reactions: number;
}

export function unreadEverywhere(
  state: Pick<
    WorkspaceState,
    | "memberships"
    | "channelLastSeq"
    | "mentionCounts"
    | "threadFollows"
    | "channelRemovals"
    | "reactionActivity"
  >,
): Unread {
  return {
    channels: Object.keys(state.memberships).filter(
      (id) => isUnread(state, id) || (state.mentionCounts[id] ?? 0) > 0,
    ),
    threads: Object.values(state.threadFollows).filter(isThreadUnread),
    removals: Object.keys(state.channelRemovals),
    reactions: state.reactionActivity.unseen,
  };
}

/** Whether Mark all read has anything to read. */
export function anythingUnread(state: Parameters<typeof unreadEverywhere>[0]): boolean {
  const { channels, threads, removals, reactions } = unreadEverywhere(state);
  return channels.length + threads.length + removals.length + reactions > 0;
}

/**
 * Reads everything: every conversation and followed thread to its newest,
 * every note of a removal, and every reaction to this account's messages. A reply naming this account in a thread it
 * does not follow is read only through that thread, and nothing on the
 * device lists those, so while the mention counts say any are unread they
 * are looked up among the mentions, newest first, a page at a time. Gives
 * back why something could not be read.
 */
export async function markEverythingRead(client: WorkspaceClient): Promise<ApiError | null> {
  const before = client.state;
  for (const channelId of Object.keys(before.memberships))
    if (isUnread(before, channelId))
      client.readMarks.markRead(channelId, before.channelLastSeq[channelId]!, { explicit: true });
  for (const follow of Object.values(before.threadFollows).filter(isThreadUnread))
    client.readMarks.markThreadRead(follow.rootId, {
      explicit: true,
      through: { channelId: follow.channelId, seq: follow.lastSeq },
    });
  const [removals, mentions, reactions] = await Promise.all([
    client.readMarks.readChannelRemovals(Object.keys(before.channelRemovals)),
    readMentionedThreads(client, before),
    before.reactionActivity.unseen > 0 ? client.seeReactions() : null,
  ]);
  return removals ?? mentions ?? reactions;
}

async function readMentionedThreads(
  client: WorkspaceClient,
  before: WorkspaceState,
): Promise<ApiError | null> {
  const waiting = Object.values(before.mentionCounts).reduce((sum, n) => sum + n, 0);
  if (waiting === 0) return null;
  const newest = new Map<ID, Message>();
  let found = 0;
  let cursor: ID | undefined;
  try {
    for (let page = 0; page < MENTION_PAGES && found < waiting; page++) {
      const { messages, nextCursor } = await client.api.call(endpoints.activity, {
        query: { mode: "mentions", cursor },
      });
      for (const message of messages) {
        if (isMessageRead(message, before)) continue;
        found++;
        const rootId = message.threadRootId;
        if (!rootId || message.broadcast || before.threadFollows[rootId]?.following) continue;
        if ((newest.get(rootId)?.seq ?? 0) < message.seq) newest.set(rootId, message);
      }
      if (!nextCursor) break;
      cursor = nextCursor;
    }
  } catch (error) {
    return failureOf(error);
  }
  for (const [rootId, message] of newest)
    client.readMarks.markThreadRead(rootId, { explicit: true, through: message });
  return null;
}
