import {
  BROADCAST_MENTION,
  CHANNEL_MENTION,
  GROUP_MENTION,
  escapeMrkdwn,
  type ID,
} from "@ownbase/protocol";
import type { Store } from "../store.js";

/**
 * Message words between the two servers of a shared channel (K32). Ids in
 * them are the sender's: `<@X>` is someone of the sender's, `<@~X>` someone
 * the receiver has as X. Anything the other side cannot open, such as a link
 * to a channel that is not shared or a user group, goes as plain words.
 */

/** `<@X>` and `<@~X>`, as the wire carries mentions. */
const WIRE_USER_MENTION = /<@(~?)([A-Za-z0-9_-]+)>/g;

/**
 * Words that read as written and do nothing: no mention, link or channel.
 * Every token on the wire opens with `<`, and a name another server chose
 * can hold any characters, so the angle brackets become look-alikes.
 */
function plainWords(text: string): string {
  return escapeMrkdwn(text.replaceAll("<", "‹").replaceAll(">", "›"));
}

/** The other side's id for a person here, or plain words when they have none. */
function personOut(store: Store, peer: string, userId: ID): string {
  const user = store.people.get(userId);
  if (!user) return "@someone";
  if (!user.remote) return `<@${userId}>`;
  if (store.sharing.peerOf(userId) === peer) {
    const theirs = store.sharing.remoteId(peer, "user", userId);
    if (theirs) return `<@~${theirs}>`;
  }
  return plainWords(`@${user.displayName}`);
}

/** Words written here, as the other server of `peer` reads them. */
export function textOut(store: Store, peer: string, text: string): string {
  return text
    .replace(WIRE_USER_MENTION, (whole, tilde: string, id: string) =>
      tilde ? whole : personOut(store, peer, id),
    )
    .replace(CHANNEL_MENTION, (_whole, id: string) => {
      const channel = store.channels.get(id);
      return channel && channel.name ? plainWords(`#${channel.name}`) : "#a-channel";
    })
    .replace(GROUP_MENTION, (_whole, id: string, label: string | undefined) => {
      const group = store.groups.get(id);
      return plainWords(group ? `@${group.handle}` : (label ?? "@a-group"));
    })
    .replace(BROADCAST_MENTION, (whole, word: string) =>
      // Everyone here is not everyone there; the channel's people are.
      word === "everyone" ? "@everyone" : whole,
    );
}

/** Words from the other server of `peer`, as this one stores them. */
export function textIn(store: Store, peer: string, text: string): string {
  return text
    .replace(WIRE_USER_MENTION, (_whole, tilde: string, id: string) => {
      if (tilde) {
        const user = store.people.get(id);
        return user && !user.remote ? `<@${id}>` : "@someone";
      }
      const local = store.sharing.localId(peer, "user", id);
      return local ? `<@${local}>` : "@someone";
    })
    .replace(CHANNEL_MENTION, () => "#a-channel")
    .replace(GROUP_MENTION, (_whole, _id: string, label: string | undefined) =>
      plainWords(label ?? "@a-group"),
    )
    .replace(BROADCAST_MENTION, (whole, word: string) =>
      word === "everyone" ? "@everyone" : whole,
    );
}
