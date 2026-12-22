import type { Message } from "@ownbase/protocol";
import type { DurableHandlers, DurableOf, DurableStep } from "./eventHandlers.js";
import type { ClientEmitter } from "./events.js";
import type { FileCache } from "./fileCache.js";
import type { HistoryLoader } from "./historyLoader.js";
import type { MessageActions } from "./messageActions.js";
import type { OptimisticWrites } from "./optimisticWrites.js";
import { pollChoicesKey, serverPollChoices } from "./polls.js";
import type { WorkspaceState } from "./workspaceState.js";

/**
 * What message events change besides the messages held, which the message
 * cache applies to every one of them afterwards: badges and Activity,
 * polls, files, saved messages and reminders, and writes of this device's
 * the server now speaks for.
 */
export function messageEvents(deps: {
  /** What a message arriving changes besides the messages held. */
  arrived(s: WorkspaceState, patch: Partial<WorkspaceState>, message: Message): void;
  events: ClientEmitter;
  /** The newest event already recorded when this connection began. */
  connectedAtSeq(): number;
  messageActions: MessageActions;
  writes: OptimisticWrites;
  files: FileCache;
  history: HistoryLoader;
}): DurableHandlers<
  | "message.created"
  | "message.updated"
  | "history.removed"
  | "message.deleted"
  | "reaction.added"
  | "reaction.removed"
  | "pin.added"
  | "pin.removed"
> {
  const { events, writes, files, history } = deps;
  const reaction = (
    event: DurableOf<"reaction.added" | "reaction.removed">,
    s: WorkspaceState,
    _patch: Partial<WorkspaceState>,
    _seq: number,
    step: DurableStep,
  ) => {
    if (event.userId !== s.self?.id) return;
    const key = { kind: "reaction", messageId: event.messageId, emoji: event.emoji } as const;
    step.heard(() => writes.heard(key, event.type === "reaction.added"));
  };
  const pin = (
    event: DurableOf<"pin.added" | "pin.removed">,
    _s: WorkspaceState,
    _patch: Partial<WorkspaceState>,
    _seq: number,
    step: DurableStep,
  ) => {
    step.changed(event.channelId);
    const pinned = event.type === "pin.added";
    step.heard(() => writes.heard({ kind: "pin", messageId: event.messageId }, pinned));
  };
  return {
    "message.created": (event, s, patch, seq) => {
      const message = { ...event.message, seq };
      if (!s.channels[message.channelId]) return;
      deps.arrived(s, patch, message);
      if (message.userId !== s.self?.id)
        events.emit("message", message, { live: seq > deps.connectedAtSeq() });
    },
    "message.updated": (event, s, patch, _seq, step) => {
      // Previews found or removed are not an edit: nothing quoting the
      // message changes, and Activity has nothing new to show (E2). Nor are
      // a poll's votes (E6).
      if (!event.previewsOnly && !event.pollOnly) step.changed(event.message.channelId);
      if (event.pollOnly && !event.message.poll?.anonymous) {
        const messageId = event.message.id;
        const mine = serverPollChoices(event.message, s.self?.id, null);
        deps.messageActions.settlePollPick(s, patch, messageId, mine);
        step.heard(() => writes.heard({ kind: "poll", messageId }, pollChoicesKey(mine)));
      }
    },
    "history.removed": (event, s, patch, seq, step) => {
      files.invalidateRoots(event.channelId, event.rootIds);
      const gone = new Set(event.rootIds);
      const threadFollows = { ...s.threadFollows };
      const saved = { ...s.saved };
      for (const rootId of gone) {
        delete threadFollows[rootId];
        delete saved[rootId];
        history.forgetThread(rootId);
      }
      patch.threadFollows = threadFollows;
      patch.saved = saved;
      // Their reminders went with them on the server.
      patch.reminders = Object.fromEntries(
        Object.entries(s.reminders).filter(
          ([messageId, reminder]) =>
            !gone.has(messageId) && !(reminder.threadRootId && gone.has(reminder.threadRootId)),
        ),
      );
      patch.removedHistory = { ...s.removedHistory, [event.channelId]: seq };
      step.changed(event.channelId);
    },
    "message.deleted": (event, s, patch, _seq, step) => {
      step.changed(event.channelId);
      events.emit("messageDeleted", event.messageId);
      if (s.pollChoices[event.messageId]) {
        const { [event.messageId]: _gone, ...pollChoices } = s.pollChoices;
        patch.pollChoices = pollChoices;
      }
      if (s.pollPicks[event.messageId]) {
        const { [event.messageId]: _gone, ...pollPicks } = s.pollPicks;
        patch.pollPicks = pollPicks;
      }
      // Its files go with it, whether or not its history is still loaded (F07).
      files.invalidateMessage(event.messageId);
    },
    "reaction.added": reaction,
    "reaction.removed": reaction,
    "pin.added": pin,
    "pin.removed": pin,
  };
}
