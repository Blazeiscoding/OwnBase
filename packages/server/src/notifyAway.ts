import {
  notifyDecision,
  type Channel,
  type Message,
  type NotifyDecision,
  type User,
} from "@ownbase/protocol";
import type { Store } from "./store.js";

/**
 * Whether a new message would notify someone who has no connection open, by
 * the same rules the app applies: their level for the conversation, mutes,
 * blocks, Do Not Disturb, their notification hours and keywords. Web push and
 * the mail about what someone missed both ask this, so the two never differ.
 */
export function awayDecision(
  store: Store,
  user: User,
  message: Message,
  channel: Channel,
  now: number,
): NotifyDecision {
  const prefs = store.channels.prefs(message.channelId, user.id);
  return notifyDecision({
    selfId: user.id,
    groupIds: store.groups.idsOf(user.id),
    message,
    senderBlocked: store.people.blockedIds(user.id).includes(message.userId),
    channelType: prefs ? channel.type : null,
    prefs: prefs ?? undefined,
    notifyDefault: store.channels.notifyDefault(user.id),
    threadMuted:
      message.threadRootId !== null &&
      store.threads.follow(user.id, message.threadRootId)?.muted === true,
    dndUntil: user.dndUntil,
    now,
    // Nobody without an open connection is "here".
    live: false,
    schedule: store.people.notifySchedule(user.id),
    timeZone: user.timeZone,
    keywords: store.people.keywords(user.id),
  });
}
