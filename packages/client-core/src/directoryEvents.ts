import type { ID } from "@ownbase/protocol";
import type { DurableHandlers, DurableOf, DurableStep } from "./eventHandlers.js";
import type { OptimisticWrites } from "./optimisticWrites.js";
import type { WorkspaceState } from "./workspaceState.js";

/**
 * Channels, who is in them, and people, as their events change them. The
 * snapshot a connection begins with already says how they are now, so an
 * event it already holds changes nothing.
 */
export function directoryEvents(
  writes: OptimisticWrites,
): DurableHandlers<
  | "channel.created"
  | "channel.updated"
  | "member.joined"
  | "member.left"
  | "user.joined"
  | "user.updated"
> {
  /** Skips an event the snapshot already holds. */
  const fresh =
    <E>(handle: Handler<E>): Handler<E> =>
    (event, s, patch, seq, step) => {
      if (!step.inSnapshot) handle(event, s, patch, seq, step);
    };
  const channel = (
    event: DurableOf<"channel.created" | "channel.updated">,
    s: WorkspaceState,
    patch: Partial<WorkspaceState>,
    seq: number,
  ) => {
    patch.channels = { ...s.channels, [event.channel.id]: event.channel };
    if (event.type === "channel.created" && event.channel.memberIds?.includes(s.self?.id ?? "")) {
      patch.memberships = { ...s.memberships, [event.channel.id]: 0 };
      patch.repliesRead = joined(s.repliesRead, event.channel.id, seq);
    }
  };
  const user = (
    event: DurableOf<"user.joined" | "user.updated">,
    s: WorkspaceState,
    patch: Partial<WorkspaceState>,
    _seq: number,
    step: DurableStep,
  ) => {
    const user = event.user;
    patch.users = { ...s.users, [user.id]: user };
    if (user.id === s.self?.id) {
      patch.self = user;
      step.heard(() => writes.heard({ kind: "dnd" }, user.dndUntil));
    }
  };
  return {
    "channel.created": fresh(channel),
    "channel.updated": fresh(channel),
    "member.joined": fresh((event, s, patch, seq) => {
      patch.memberChanges = { ...s.memberChanges, [event.channelId]: seq };
      if (event.userId === s.self?.id) {
        // Joined with what was there read, as the server keeps it.
        patch.memberships = {
          ...s.memberships,
          [event.channelId]: s.memberships[event.channelId] ?? seq,
        };
        if (!(event.channelId in s.memberships))
          patch.repliesRead = joined(s.repliesRead, event.channelId, seq);
      }
      const ch = s.channels[event.channelId];
      if (ch?.memberIds && !ch.memberIds.includes(event.userId)) {
        patch.channels = {
          ...s.channels,
          [ch.id]: { ...ch, memberIds: [...ch.memberIds, event.userId] },
        };
      }
    }),
    "member.left": fresh((event, s, patch, seq, step) => {
      patch.memberChanges = { ...s.memberChanges, [event.channelId]: seq };
      if (event.userId === s.self?.id) {
        step.changed(event.channelId);
        const { [event.channelId]: _gone, ...rest } = s.memberships;
        patch.memberships = rest;
        const { [event.channelId]: _floor, ...repliesRead } = s.repliesRead;
        patch.repliesRead = repliesRead;
        // Notification settings belong to the membership, which a rejoin
        // starts afresh, and a choice still being saved has nowhere to go.
        const { [event.channelId]: _prefs, ...prefs } = s.prefs;
        const { [event.channelId]: _write, ...prefsWrites } = s.prefsWrites;
        patch.prefs = prefs;
        patch.prefsWrites = prefsWrites;
        writes.forget({ kind: "prefs", channelId: event.channelId });
      }
      const ch = s.channels[event.channelId];
      if (ch?.memberIds) {
        patch.channels = {
          ...s.channels,
          [ch.id]: { ...ch, memberIds: ch.memberIds.filter((id) => id !== event.userId) },
        };
      }
    }),
    "user.joined": fresh(user),
    "user.updated": fresh(user),
  };
}

/**
 * `repliesRead` after joining a channel at `seq`: its replies until then are
 * not this account's to catch up on, as the server counts them on joining.
 */
type Handler<E> = (
  event: E,
  s: WorkspaceState,
  patch: Partial<WorkspaceState>,
  seq: number,
  step: DurableStep,
) => void;

export function joined(repliesRead: Record<ID, number>, channelId: ID, seq: number) {
  return { ...repliesRead, [channelId]: seq };
}
