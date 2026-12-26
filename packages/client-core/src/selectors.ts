import {
  endpoints,
  isAdministrator,
  mayCreateChannel,
  mayInvitePeople,
  mayPostInChannel,
  mayUnder,
  roleMayCall,
  type Channel,
  type ID,
  type Message,
  type ThreadFollow,
  type User,
} from "@ownbase/protocol";
import type { ConnectionStatus, WorkspaceState } from "./workspaceState.js";

type ReadState = Pick<WorkspaceState, "memberships" | "channelLastSeq">;

export function isUnread(state: ReadState, channelId: ID): boolean {
  return (state.channelLastSeq[channelId] ?? 0) > (state.memberships[channelId] ?? 0);
}

export function isThreadUnread(follow: ThreadFollow): boolean {
  return follow.following && follow.lastSeq > follow.lastReadSeq;
}

/**
 * Whom a one-to-one DM is with, when this account blocked them (E12): that
 * conversation leaves the sidebar and its unread counts, and its composer
 * gives way to unblocking. A group DM stays, only their messages folding.
 */
export function blockedPartner(
  channel: Channel | undefined,
  selfId: ID | undefined,
  blocked: ID[],
): ID | null {
  if (!channel || channel.type !== "dm" || !blocked.length) return null;
  const other = channel.memberIds?.find((id) => id !== selfId);
  return other && blocked.includes(other) ? other : null;
}

/**
 * Whom a one-to-one DM is with, when their account is deactivated: nobody
 * reads what is written there until an admin reactivates them, so the
 * conversation stays readable but takes no new messages or calls.
 */
export function deactivatedPartner(
  channel: Channel | undefined,
  selfId: ID | undefined,
  users: Record<ID, User>,
): ID | null {
  if (!channel || channel.type !== "dm") return null;
  const other = channel.memberIds?.find((id) => id !== selfId);
  return other && users[other]?.deactivated ? other : null;
}

/** Unread mentions everywhere but the conversation on screen. */
export function mentionsElsewhere(
  state: Pick<WorkspaceState, "mentionCounts">,
  activeChannelId: ID | null,
): number {
  let sum = 0;
  for (const [id, count] of Object.entries(state.mentionCounts))
    if (id !== activeChannelId) sum += count;
  return sum;
}

/** When Do Not Disturb ends, while it is on at `now`; otherwise null. */
export function snoozedUntil(dndUntil: number | null | undefined, now = Date.now()): number | null {
  return dndUntil != null && dndUntil > now ? dndUntil : null;
}

export function isSnoozed(dndUntil: number | null | undefined, now = Date.now()): boolean {
  return snoozedUntil(dndUntil, now) !== null;
}

/**
 * Whether the server has ended this session: signed out, or refusing the
 * account until its password is replaced.
 */
export function isSignedOut(status: ConnectionStatus): boolean {
  return status === "auth_failed" || status === "password_change_required";
}

export function selfIsAdministrator(state: Pick<WorkspaceState, "self">): boolean {
  return isAdministrator(state.self?.role);
}

/**
 * Whether this account may call the endpoint `name`, by the access the
 * endpoint table gives it: the server's own rule, so what the UI offers and
 * what the server lets through cannot drift apart.
 */
export function selfMay(
  state: Pick<WorkspaceState, "self">,
  name: keyof typeof endpoints,
): boolean {
  return roleMayCall(endpoints[name].access, state.self?.role);
}

type PermissionState = Pick<WorkspaceState, "self" | "workspacePermissions" | "userGroups">;

/**
 * The user groups this account is in (K33), which may hold permissions. A
 * guest is shown no groups, and being in one gives a guest nothing.
 */
export function selfGroupIds(state: Pick<WorkspaceState, "self" | "userGroups">): ID[] {
  const selfId = state.self?.id;
  if (!selfId) return [];
  return Object.values(state.userGroups)
    .filter((group) => group.memberIds.includes(selfId))
    .map((group) => group.id);
}

/**
 * Whether this account may create a channel of `type` now, or of either
 * kind when none is named (K23): the server's rule, so nothing is offered
 * that would only be refused.
 */
export function selfMayCreateChannel(state: PermissionState, type?: "public" | "private"): boolean {
  const may = (kind: "public" | "private") =>
    mayCreateChannel(state.workspacePermissions, kind, state.self?.role, selfGroupIds(state));
  return type ? may(type) : may("public") || may("private");
}

/** Whether this account may invite people to the workspace now (K23). */
export function selfMayInvite(state: PermissionState): boolean {
  return mayInvitePeople(state.self, state.workspacePermissions, selfGroupIds(state));
}

/** Whether this account may notify a whole channel with @channel or @here now (K23). */
export function selfMayNotifyChannel(state: PermissionState): boolean {
  return mayUnder(
    state.workspacePermissions,
    "notifyChannel",
    state.self?.role,
    selfGroupIds(state),
  );
}

/**
 * Whether this account may post in a channel's own timeline, rather than
 * only reply in its threads: everywhere but an announcement channel it does
 * not manage (K23).
 */
export function selfMayPostIn(
  state: Pick<WorkspaceState, "self" | "channels" | "memberships" | "userGroups">,
  channelId: ID,
): boolean {
  const channel = state.channels[channelId];
  return (
    !channel ||
    mayPostInChannel(
      state.self ?? undefined,
      channel,
      channelId in state.memberships,
      selfGroupIds(state),
    )
  );
}

/**
 * Whether this account may pin or unpin messages in a channel now: the
 * server's rule, so the Pin action shows only where it would be taken. Not
 * in an archived channel, not while timed out, and in an announcement
 * channel only for those who may post there (K23, K24).
 */
export function selfMayChangePins(
  state: Pick<
    WorkspaceState,
    "self" | "channels" | "memberships" | "userGroups" | "timeout" | "clockSkewMs"
  >,
  channelId: ID,
  now = Date.now(),
): boolean {
  if (!selfMay(state, "pinMessage")) return false;
  if (state.channels[channelId]?.archived) return false;
  if (state.timeout && state.timeout.until - (state.clockSkewMs ?? 0) > now) return false;
  return selfMayPostIn(state, channelId);
}

/** Followed threads with replies this account has not read. */
export function unreadThreadCount(threadFollows: Record<ID, ThreadFollow>): number {
  return Object.values(threadFollows).filter(isThreadUnread).length;
}

/**
 * Whether this account has read a message; the server's count of unread
 * messages is the same rule. The channel's cursor reads what the channel
 * shows. A reply is read through its thread: by the thread's cursor, or, in a
 * thread this account has no cursor for, as far as the membership's
 * `repliesRead`. A reply also sent to the channel is read by either cursor.
 */
export function isMessageRead(
  message: Pick<Message, "channelId" | "seq" | "threadRootId" | "broadcast">,
  state: Pick<WorkspaceState, "memberships" | "threadFollows" | "repliesRead">,
): boolean {
  const channelRead = state.memberships[message.channelId] ?? 0;
  if (!message.threadRootId) return message.seq <= channelRead;
  const follow = state.threadFollows[message.threadRootId];
  const threadRead = follow?.lastReadSeq;
  // Also sent to the channel, and read there; unless the thread was marked
  // unread since the channel was last read past where it then stood.
  const held = follow?.unreadHold !== undefined && channelRead <= follow.unreadHold;
  if (message.broadcast && message.seq <= channelRead && !held) return true;
  return message.seq <= (threadRead ?? state.repliesRead[message.channelId] ?? 0);
}
