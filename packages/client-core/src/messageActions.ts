import { endpoints } from "@ownbase/protocol";
import type { ID, Message } from "@ownbase/protocol";
import type { StoreApi } from "zustand/vanilla";
import { doneOf, failureOf, notConnected } from "./answers.js";
import { ApiError, type Api } from "./api.js";
import { patchMessage, withReaction } from "./messageCache.js";
import { unlessWriting, type OptimisticWrites } from "./optimisticWrites.js";
import { pollChoicesKey, pollChoicesOfKey, serverPollChoices } from "./polls.js";
import type { WorkspaceState } from "./workspaceState.js";
import type { EphemeralHandlers } from "./eventHandlers.js";

/**
 * What this account does to messages it sees: reactions, votes, pins, saves,
 * reminders and taking a link preview off, each shown at once where it can be.
 */
export class MessageActions {
  constructor(
    private readonly api: Api,
    private readonly store: StoreApi<WorkspaceState>,
    private readonly writes: OptimisticWrites,
  ) {}

  /** What the server says this account saved and chose in polls, on this device or another. */
  readonly ephemeral: EphemeralHandlers<"saved" | "poll.choices"> = {
    saved: (event, s) =>
      unlessWriting(this.writes, { kind: "save", messageId: event.messageId }, event.saved, {
        saved: withSaved(s.saved, event.messageId, event.saved),
      }),
    "poll.choices": (event, s) => {
      const pollChoices = { ...s.pollChoices };
      if (event.choices.length > 0) pollChoices[event.messageId] = event.choices;
      else delete pollChoices[event.messageId];
      const patch: Partial<WorkspaceState> = { pollChoices };
      this.settlePollPick(s, patch, event.messageId, event.choices);
      this.store.setState(patch);
      this.writes.heard(
        { kind: "poll", messageId: event.messageId },
        pollChoicesKey(event.choices),
      );
    },
  };

  private get state(): WorkspaceState {
    return this.store.getState();
  }

  /** Shows a change to one held message at once, before the server has it. */
  private showOnMessage(messageId: ID, change: (message: Message) => Message): void {
    this.store.setState((s) => {
      const messages = patchMessage(s, messageId, change).messages;
      return messages === s.messages ? {} : { messages };
    });
  }

  private heldOr(message: Message): Message {
    return this.state.messages[message.id] ?? message;
  }

  /**
   * Adds this account's reaction, or takes it back, shown at once (see
   * `OptimisticWrites`). Resolves with the server's refusal, or null.
   */
  toggleReaction(message: Message, emoji: string): Promise<ApiError | null> {
    const selfId = this.state.self?.id;
    if (!selfId) return Promise.resolve(notConnected());
    const mine = (m: Message) =>
      m.reactions.some((g) => g.emoji === emoji && g.userIds.includes(selfId));
    return this.writes.write(
      { kind: "reaction", messageId: message.id, emoji },
      !mine(this.heldOr(message)),
      {
        read: () => mine(this.heldOr(message)),
        show: (on) => this.showOnMessage(message.id, (m) => withReaction(m, emoji, selfId, on)),
        send: async (on) => {
          await (on
            ? this.api.call(endpoints.addReaction, { params: { id: message.id, emoji } })
            : this.api.call(endpoints.removeReaction, { params: { id: message.id, emoji } }));
        },
      },
    );
  }

  /**
   * Votes in a poll, replacing this account's choices; none takes the vote
   * back. Shown at once; the latest choice is the one that stands. Resolves
   * with the server's refusal, such as for a poll closed meanwhile, or null.
   */
  vote(message: Message, choices: number[]): Promise<ApiError | null> {
    const messageId = message.id;
    const key = { kind: "poll", messageId } as const;
    const anonymous = message.poll?.anonymous ?? false;
    const shown = (s: WorkspaceState) =>
      pollChoicesKey(s.pollPicks[messageId] ?? this.serverChoicesIn(messageId, anonymous, s));
    return this.writes.write(key, pollChoicesKey(choices), {
      read: () => shown(this.state),
      show: (chosen) =>
        this.store.setState((s) => {
          const server = this.serverChoicesIn(messageId, anonymous, s);
          // Settled, and what the server is known to have: nothing to hold.
          if (!this.writes.isPending(key) && pollChoicesKey(server) === chosen) {
            if (!s.pollPicks[messageId]) return {};
            const { [messageId]: _settled, ...pollPicks } = s.pollPicks;
            return { pollPicks };
          }
          return { pollPicks: { ...s.pollPicks, [messageId]: pollChoicesOfKey(chosen) } };
        }),
      send: async (chosen) => {
        const answer = await this.api.call(endpoints.votePoll, {
          params: { id: messageId },
          body: { choices: pollChoicesOfKey(chosen) },
        });
        if (anonymous)
          this.store.setState((s) => {
            const pollChoices = { ...s.pollChoices };
            if (answer.choices.length > 0) pollChoices[messageId] = answer.choices;
            else delete pollChoices[messageId];
            return { pollChoices };
          });
        return pollChoicesKey(answer.choices);
      },
    });
  }

  /** Its author closes a poll for good. Resolves with the server's refusal, or null. */
  closePoll(message: Message): Promise<ApiError | null> {
    return doneOf(async () => {
      const { message: closed } = await this.api.call(endpoints.closePoll, {
        params: { id: message.id },
      });
      const closedAt = closed.poll?.closedAt ?? null;
      // Only that it closed: the counts are whatever was last heard.
      this.showOnMessage(message.id, (m) =>
        m.poll && m.poll.closedAt === null ? { ...m, poll: { ...m.poll, closedAt } } : m,
      );
    });
  }

  /** What the server has as this account's choices in a poll, from what is held of it. */
  private serverChoicesIn(messageId: ID, anonymous: boolean, s = this.state): number[] {
    if (anonymous) return s.pollChoices[messageId] ?? [];
    const message = s.messages[messageId];
    return message ? serverPollChoices(message, s.self?.id, null) : [];
  }

  /**
   * The server is heard to have `server` as this account's choices in a poll.
   * A pick made here and settled is dropped once it matches; one still being
   * sent stays shown until its answer.
   */
  settlePollPick(
    s: WorkspaceState,
    patch: Partial<WorkspaceState>,
    messageId: ID,
    server: number[],
  ): void {
    const picks = patch.pollPicks ?? s.pollPicks;
    const picked = picks[messageId];
    if (!picked || this.writes.isPending({ kind: "poll", messageId })) return;
    if (pollChoicesKey(picked) !== pollChoicesKey(server)) return;
    const { [messageId]: _settled, ...rest } = picks;
    patch.pollPicks = rest;
  }

  /** Pins a message or takes its pin off, shown at once; the channel-wide event confirms it. */
  togglePin(message: Message): Promise<ApiError | null> {
    return this.writes.write({ kind: "pin", messageId: message.id }, !message.pinned, {
      read: () => this.heldOr(message).pinned,
      show: (pinned) =>
        this.showOnMessage(message.id, (m) => (m.pinned === pinned ? m : { ...m, pinned })),
      send: async (pinned) => {
        await (pinned
          ? this.api.call(endpoints.pinMessage, { params: { id: message.id } })
          : this.api.call(endpoints.unpinMessage, { params: { id: message.id } }));
      },
    });
  }

  /**
   * Saves a message for later or lets it go, shown at once; this account's
   * devices get the echo. Pass `save` to repeat an earlier intent, so trying a
   * refused save again saves even if the state has changed elsewhere since,
   * rather than flipping.
   */
  toggleSaved(messageId: ID, save = !this.state.saved[messageId]): Promise<ApiError | null> {
    return this.writes.write({ kind: "save", messageId }, save, {
      read: () => !!this.state.saved[messageId],
      show: (on) =>
        this.store.setState((s) =>
          !!s.saved[messageId] === on ? {} : { saved: withSaved(s.saved, messageId, on) },
        ),
      send: async (on) => {
        await (on
          ? this.api.call(endpoints.saveMessage, { params: { id: messageId } })
          : this.api.call(endpoints.unsaveMessage, { params: { id: messageId } }));
      },
    });
  }

  /**
   * Sets a reminder about a message, or moves the one there, once the server
   * has it. Resolves with its refusal, such as for a time already past, or null.
   */
  setReminder(messageId: ID, at: number): Promise<ApiError | null> {
    return doneOf(async () => {
      const { reminder } = await this.api.call(endpoints.setReminder, {
        params: { id: messageId },
        body: { at },
      });
      this.store.setState((s) => ({ reminders: { ...s.reminders, [messageId]: reminder } }));
    });
  }

  /** Removes a reminder, done or cancelled. One already gone counts as removed. */
  async cancelReminder(messageId: ID): Promise<ApiError | null> {
    try {
      await this.api.call(endpoints.cancelReminder, { params: { id: messageId } });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) return failureOf(error);
    }
    this.store.setState((s) => {
      if (!s.reminders[messageId]) return {};
      const { [messageId]: _gone, ...reminders } = s.reminders;
      return { reminders };
    });
    return null;
  }

  /**
   * Takes a preview off one of this account's messages. It goes from view at
   * once; the server's `message.updated` says the same, and a refusal puts it
   * back and resolves with why.
   */
  removeLinkPreview(message: Message, previewId: ID): Promise<ApiError | null> {
    const has = (m: Message) => m.previews.some((p) => p.id === previewId);
    return this.writes.write({ kind: "linkPreview", previewId }, false, {
      read: () => has(this.heldOr(message)),
      show: (shown) =>
        this.showOnMessage(message.id, (m) => {
          if (has(m) === shown) return m;
          return shown
            ? { ...m, previews: message.previews }
            : { ...m, previews: m.previews.filter((p) => p.id !== previewId) };
        }),
      send: async () => {
        await this.api.call(endpoints.removeLinkPreview, { params: { id: previewId } });
      },
    });
  }
}

export function withSaved(saved: Record<ID, true>, messageId: ID, on: boolean): Record<ID, true> {
  const next = { ...saved };
  if (on) next[messageId] = true;
  else delete next[messageId];
  return next;
}
