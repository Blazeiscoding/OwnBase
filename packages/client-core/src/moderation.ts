import {
  channelPermissions,
  isAdministrator,
  isDirect,
  type ID,
  type Message,
} from "@ownbase/protocol";
import { threadReplies, timelineMessages } from "./messageCache.js";
import type { WorkspaceState } from "./workspaceState.js";

// Slowmode and time outs (K24), asked only by the lines that show them. Its
// own entry point, `@ownbase/client-core/moderation`, rather than the index:
// the index is on the app's first screen, and all it names comes with it.

/**
 * Whether this account's time out keeps it from writing here at `now` (K24):
 * everywhere but a direct message whose others are all owners or admins. A
 * time out ends at its time by the server's clock, which says nothing then.
 */
export function selfTimedOutIn(
  state: Pick<WorkspaceState, "timeout" | "self" | "channels" | "users" | "clockSkewMs">,
  channelId: ID,
  now = Date.now(),
): boolean {
  if (!state.timeout || state.timeout.until - (state.clockSkewMs ?? 0) <= now) return false;
  const channel = state.channels[channelId];
  if (!channel || !isDirect(channel.type)) return true;
  const others = (channel.memberIds ?? []).filter((id) => id !== state.self?.id);
  return others.length === 0 || !others.every((id) => isAdministrator(state.users[id]?.role));
}

/**
 * Until when, by this device's clock, slowmode holds this account's next
 * message here (K24), or 0: the server's rule, from its own messages and
 * those still sending. A thread has a window of its own; a reply also sent
 * to the channel waits for the channel's too.
 */
export function slowmodeUntil(
  state: WorkspaceState,
  channelId: ID,
  threadRootId?: ID,
  alsoToChannel = false,
): number {
  const channel = state.channels[channelId];
  const window = (channel?.slowmodeSeconds ?? 0) * 1000;
  const self = state.self;
  if (!window || !self || channelPermissions(self, channel!, channelId in state.memberships).manage)
    return 0;
  const since = Date.now() - window;
  let last = 0;
  const skew = state.clockSkewMs ?? 0;
  const lastIn = (messages: Message[]) => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.createdAt - skew < since) return;
      if (m.userId === self.id && !m.call) return (last = Math.max(last, m.createdAt - skew));
    }
  };
  if (threadRootId) lastIn(threadReplies(state, threadRootId) ?? []);
  if (!threadRootId || alsoToChannel) lastIn(timelineMessages(state, channelId));
  for (const p of state.pending) {
    const inChannel = !p.threadRootId || p.broadcast;
    if (
      p.channelId === channelId &&
      p.userId === self.id &&
      !p.failed &&
      (threadRootId ? p.threadRootId === threadRootId || (alsoToChannel && inChannel) : inChannel)
    )
      last = Math.max(last, p.createdAt);
  }
  return last > since ? last + window : 0;
}
