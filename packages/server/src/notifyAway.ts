import {
  notifyDecision,
  type Channel,
  type ID,
  type Message,
  type NotifyDecision,
} from "@ownbase/protocol";
import type { Store } from "./store.js";

/**
 * Whether a new message would notify each of these people, who have no
 * connection open, by the same rules the app applies: their level for the
 * conversation, the threads they follow, mutes, blocks, Do Not Disturb, their notification hours and
 * keywords. Web push and the mail about what someone missed both ask this,
 * so the two never differ. What the rule weighs is read for everyone at once
 * (a few statements, not several per person); someone deactivated, or with
 * no account, gets no decision.
 */
export function awayDecisions(
  store: Store,
  userIds: readonly ID[],
  message: Message,
  channel: Channel,
  now: number,
): Map<ID, NotifyDecision> {
  const decisions = new Map<ID, NotifyDecision>();
  if (userIds.length === 0) return decisions;
  const settings = store.channels.awaySettings(message.channelId, userIds, message);
  const groupIds = store.groups.idsOfEach(userIds);
  const keywords = store.people.keywordsOfEach(userIds);
  for (const person of settings) {
    decisions.set(
      person.userId,
      notifyDecision({
        selfId: person.userId,
        groupIds: groupIds.get(person.userId) ?? [],
        message,
        senderBlocked: person.senderBlocked,
        channelType: person.prefs ? channel.type : null,
        prefs: person.prefs ?? undefined,
        notifyDefault: person.notifyDefault,
        threadMuted: message.threadRootId !== null && person.threadMuted,
        threadFollowed: message.threadRootId !== null && person.threadFollowed,
        dndUntil: person.dndUntil,
        now,
        // Nobody without an open connection is "here".
        live: false,
        schedule: person.schedule,
        timeZone: person.timeZone,
        keywords: keywords.get(person.userId) ?? [],
      }),
    );
  }
  return decisions;
}
