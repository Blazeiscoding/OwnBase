import { isDirect, type EventEnvelope, type ID } from "@ownbase/protocol";
import type { ServerContext } from "../core/context.js";
import { awayDecisions } from "../notifyAway.js";
import type { Mail } from "./mailer.js";
import { missedMail } from "./mails.js";

/** When the mail about what someone missed goes. */
export interface MissedMailTiming {
  /** How long a message waits unread before it is mailed about. */
  delayMs: number;
  /** The least time between two such mails to one person. */
  gapMs: number;
}

const MISSED_MAIL_TIMING: MissedMailTiming = {
  delayMs: 15 * 60_000,
  gapMs: 60 * 60_000,
};

/** The most messages one mail keeps track of; more only adds to the wait. */
const MISSED_MAX = 50;

interface Missed {
  messageId: ID;
  channelId: ID;
  threadRootId: ID | null;
  seq: number;
}

/**
 * Mail about direct messages, mentions and replies in followed threads someone
 * has not read (item 37), for an account that turned it on and has a confirmed
 * address. A message that would notify them while they have no connection
 * open starts a wait; when it
 * ends, whatever is still unread goes in one mail, and the next waits at least
 * `gapMs`. The mail says how many and where, never what they say. The waits
 * live in memory, so a restart forgets them.
 */
export function watchMissed(
  ctx: ServerContext,
  send: (mail: Mail) => void,
  /** The workspace's own address, or null while it has none to link to. */
  base: () => string | null,
) {
  const { store, gateway, lifecycle, opts, settings } = ctx;
  const timing = { ...MISSED_MAIL_TIMING, ...opts.missedMailTiming };
  const waiting = new Map<ID, { timer: NodeJS.Timeout; missed: Missed[] }>();
  const lastMailed = new Map<ID, number>();
  lifecycle.onClose(() => {
    for (const { timer } of waiting.values()) clearTimeout(timer);
    waiting.clear();
  });
  lifecycle.hourly(() => {
    const now = Date.now();
    for (const [userId, at] of lastMailed) if (now - at >= timing.gapMs) lastMailed.delete(userId);
  });

  const stillUnread = (userId: ID, missed: Missed): boolean => {
    const read =
      missed.threadRootId === null
        ? store.channels.lastReadSeq(missed.channelId, userId)
        : (store.threads.follow(userId, missed.threadRootId)?.lastReadSeq ?? null);
    // No longer a member, or the thread is gone.
    if (read === null) return false;
    return missed.seq > read && store.messages.get(missed.messageId) !== null;
  };

  const mailAbout = (userId: ID, missed: Missed[]) => {
    const user = store.people.get(userId);
    if (!user || user.deactivated || gateway.isOnline(userId)) return;
    if (!store.people.notifyEmail(userId)) return;
    const { email, verifiedAt } = store.email.addressOf(userId);
    const link = base();
    if (!email || verifiedAt === null || !link) return;
    const places = new Map<ID, { label: string; count: number }>();
    for (const item of missed) {
      if (!stillUnread(userId, item)) continue;
      const place = places.get(item.channelId);
      if (place) {
        place.count++;
        continue;
      }
      const channel = store.channels.get(item.channelId);
      if (!channel) continue;
      let label = `#${channel.name || "a channel"}`;
      if (isDirect(channel.type)) {
        const from = store.messages.get(item.messageId)?.userId;
        const name = from ? store.people.get(from)?.displayName : undefined;
        label = name ? `a direct message from ${name}` : "a direct message";
      }
      places.set(item.channelId, { label, count: 1 });
    }
    if (places.size === 0) return;
    lastMailed.set(userId, Date.now());
    send(
      missedMail({
        to: email,
        workspace: settings.get("workspaceName"),
        places: [...places.values()],
        link,
      }),
    );
  };

  const wait = (userId: ID, missed: Missed, now: number) => {
    const pending = waiting.get(userId);
    if (pending) {
      if (pending.missed.length < MISSED_MAX) pending.missed.push(missed);
      return;
    }
    const last = lastMailed.get(userId);
    const at = Math.max(now + timing.delayMs, last === undefined ? 0 : last + timing.gapMs);
    const timer = setTimeout(() => {
      const ready = waiting.get(userId);
      waiting.delete(userId);
      if (ready)
        ctx.background.afterCommitted("mail what someone missed", () =>
          mailAbout(userId, ready.missed),
        );
    }, at - now);
    timer.unref();
    waiting.set(userId, { timer, missed: [missed] });
  };

  const posted = (envelope: EventEnvelope) => {
    if (envelope.event.type !== "message.created") return;
    const message = envelope.event.message;
    const channel = store.channels.get(message.channelId);
    if (!channel) return;
    const now = Date.now();
    const away = store.people
      .mailedMembers(message.channelId)
      .map((member) => member.userId)
      .filter((userId) => userId !== message.userId && !gateway.isOnline(userId));
    for (const [userId, decision] of awayDecisions(store, away, message, channel, now)) {
      // Direct messages, what names them and replies in threads they follow,
      // not every message of a busy channel.
      if (!decision.notify || decision.reason === "all" || decision.reason === "broadcast")
        continue;
      wait(
        userId,
        {
          messageId: message.id,
          channelId: message.channelId,
          threadRootId: message.threadRootId,
          seq: envelope.seq,
        },
        now,
      );
    }
  };

  /** New messages since the last turn, worked through on the next. */
  const queue: EventEnvelope[] = [];
  const later = lifecycle.laterTurn(() => {
    for (const envelope of queue.splice(0))
      ctx.background.afterCommitted("note what someone missed", () => posted(envelope));
  });
  return (events: readonly EventEnvelope[]) => {
    for (const envelope of events)
      if (envelope.event.type === "message.created") queue.push(envelope);
    if (queue.length > 0) later();
  };
}
