import { customEmojiName, type Message } from "@ownbase/protocol";
import type { DurableRegistry, EphemeralRegistry } from "../events/registry.js";

/** A reaction as apps are sent it: a custom emoji's bare name, as Slack's; any other as it is. */
const reactionForApps = (emoji: string) => customEmojiName(emoji) ?? emoji;

const slackPosted = (m: Message) => ({
  type: "message",
  channel: m.channelId,
  user: m.userId,
  text: m.text,
  ts: m.id,
  ...(m.threadRootId ? { thread_ts: m.threadRootId } : {}),
});

const slackChanged = (m: Message) => ({
  type: "message",
  subtype: "message_changed",
  channel: m.channelId,
  ts: m.id,
  message: { type: "message", user: m.userId, text: m.text, ts: m.id },
});

/**
 * The events of messages, reactions and threads. `ts` in a Slack shape
 * is our message id: Slack treats it as opaque, and ours sorts the same way
 * theirs does.
 */
export const messageDurable = {
  "message.created": {
    channel: (event) => event.message.channelId,
    message: (event) => event.message.id,
    effects(event, seq, store) {
      const message = event.message;
      store.messages.stampSeq(
        message.id,
        message.channelId,
        seq,
        !message.threadRootId || message.broadcast === true,
      );
      message.seq = seq;
      if (message.threadRootId) {
        // Every way a reply can be written arrives here, so following belongs
        // here too rather than in each of the routes that can create one.
        store.threads.autoFollow(message.threadRootId, message.userId, seq);
        const root = store.messages.get(message.threadRootId);
        store.threads.tellFollowers(message.threadRootId, [
          message.userId,
          ...(root ? [root.userId] : []),
        ]);
      }
      const named = store.messages.mentionedMemberIds(
        message.channelId,
        message.text,
        message.userId,
      );
      // A reply that notified the author of what it answers counts for them.
      const pinged = message.replyTo?.ping ? message.replyTo.userId : null;
      store.outbox.mentions(
        pinged && !named.includes(pinged) && store.channels.isMember(message.channelId, pinged)
          ? [...named, pinged]
          : named,
      );
    },
    app: {
      actor: (event) => event.message.userId,
      slack: (event) => slackPosted(event.message),
      redact: (posted: ReturnType<typeof slackPosted>) => ({ ...posted, text: "" }),
    },
  },
  "message.updated": {
    channel: (event) => event.message.channelId,
    message: (event) => event.message.id,
    app: {
      actor: (event) => event.message.userId,
      // Previews found or removed, and a poll's votes, change nothing an app was told (E2, E6).
      slack: (event) => (event.previewsOnly || event.pollOnly ? null : slackChanged(event.message)),
      redact: (changed: ReturnType<typeof slackChanged>) => ({
        ...changed,
        message: { ...changed.message, text: "" },
      }),
    },
  },
  "message.deleted": {
    channel: (event) => event.channelId,
    message: (event) => event.messageId,
    // Mentions it made are recounted by `MessageStore.delete`, which reads
    // whom it named before the rows go.
    effects(event, _seq, store) {
      store.reminders.dropForMessage(event.messageId);
    },
    app: {
      actor: () => null,
      slack: (event) => ({
        type: "message",
        subtype: "message_deleted",
        channel: event.channelId,
        deleted_ts: event.messageId,
      }),
    },
  },
  // A removed mention no longer counts: `MessageStore.purgeBefore` recounts
  // whom what went named, read before the rows go.
  "history.removed": {
    channel: (event) => event.channelId,
  },
  "reaction.added": {
    channel: (event) => event.channelId,
    app: {
      actor: (event) => event.userId,
      slack: (event) => ({
        type: "reaction_added",
        user: event.userId,
        // Slack sends the name without colons. Ours is the emoji itself, but
        // for a custom emoji, which goes as Slack's name for it (J12).
        reaction: reactionForApps(event.emoji),
        item: { type: "message", channel: event.channelId, ts: event.messageId },
      }),
    },
  },
  "reaction.removed": {
    channel: (event) => event.channelId,
    app: {
      actor: (event) => event.userId,
      slack: (event) => ({
        type: "reaction_removed",
        user: event.userId,
        reaction: reactionForApps(event.emoji),
        item: { type: "message", channel: event.channelId, ts: event.messageId },
      }),
    },
  },
} satisfies Partial<DurableRegistry>;

export const messageEphemeral = {
  mentions: "person",
  "reactions.changed": "person",
  "reactions.seen": "person",
} as const satisfies Partial<EphemeralRegistry>;
