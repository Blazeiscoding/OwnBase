import {
  MESSAGE_TEXT_MAX,
  type EventEnvelope,
  type ID,
  type Message,
  type User,
} from "@ownbase/protocol";
import type { Store } from "../store.js";
import type { LinkRow } from "./store.js";
import { textOut } from "./text.js";
import type { FileWire, MessageWire, PersonWire, WireEvent } from "./wire.js";

/**
 * What the other server of a shared channel is told of the changes made here
 * (K32). Read from each event as it is recorded, inside its transaction, so a
 * change and the note that it must be sent commit together or not at all.
 *
 * Only what this workspace's own people did is sent. What the other
 * workspace's people did came from there, and a message that came from there
 * has its id mapped here; an admin removing such a message removes it from
 * this copy alone.
 */

/** A person here, as the other server keeps a copy of them. */
export function personWireOf(user: User): PersonWire {
  return {
    id: user.id,
    handle: user.handle,
    displayName: user.displayName,
    isBot: user.isBot,
    statusText: user.statusText,
    statusEmoji: user.statusEmoji,
    ...(user.title ? { title: user.title } : {}),
    ...(user.pronouns ? { pronouns: user.pronouns } : {}),
    ...(user.about ? { about: user.about } : {}),
    ...(user.timeZone ? { timeZone: user.timeZone } : {}),
    ...(user.avatarVersion ? { avatarVersion: user.avatarVersion } : {}),
    ...(user.deactivated ? { deactivated: true } : {}),
  };
}

/** A message's id as the other side knows it: theirs when it came from there. */
function messageIdOut(store: Store, link: LinkRow, id: ID): string {
  const theirs = store.sharing.remoteId(link.peer_workspace_id!, "message", id);
  return theirs ? `~${theirs}` : id;
}

/** Whether a message here came from the other workspace of `link`. */
function cameFromPeer(store: Store, link: LinkRow, id: ID): boolean {
  return store.sharing.remoteId(link.peer_workspace_id!, "message", id) !== null;
}

/** Whether `userId` is one of this workspace's own people. */
const isOurs = (store: Store, userId: ID): boolean => {
  const user = store.people.get(userId);
  return !!user && !user.remote;
};

function messageWireOf(store: Store, link: LinkRow, message: Message): MessageWire {
  const peer = link.peer_workspace_id!;
  let text = textOut(store, peer, message.text);
  // A forward's card cannot be opened there; its words go as a quote.
  const forwarded = message.forwardedFrom;
  if (forwarded && !forwarded.deleted && !forwarded.hidden) {
    const author = store.people.get(forwarded.userId);
    const quoted = textOut(store, peer, forwarded.text)
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    text = [text, `Forwarded from ${author?.displayName ?? "someone"}:`, quoted]
      .filter(Boolean)
      .join("\n");
  }
  const files: FileWire[] = message.files.map((file) => ({
    id: file.id,
    name: file.name,
    mime: file.mime,
    size: file.size,
    width: file.width,
    height: file.height,
    ...(file.voice ? { voice: file.voice } : {}),
  }));
  // A GIF that plays through this server would not play there.
  const playsThere = !!message.gif && /^https:\/\//.test(message.gif.url);
  if (message.gif && !playsThere && !text.trim()) text = message.gif.title || "GIF";
  return {
    id: message.id,
    userId: message.userId,
    text: text.slice(0, MESSAGE_TEXT_MAX),
    threadRootId: message.threadRootId ? messageIdOut(store, link, message.threadRootId) : null,
    broadcast: message.broadcast,
    replyToId: message.replyTo ? messageIdOut(store, link, message.replyTo.id) : null,
    files,
    ...(playsThere ? { gif: message.gif! } : {}),
    createdAt: message.createdAt,
  };
}

/**
 * The wire events `envelope` means for `link`, the link of the channel it
 * happened in; none when it is nothing the other side is told.
 */
export function wireEventsFor(store: Store, link: LinkRow, envelope: EventEnvelope): WireEvent[] {
  const { event } = envelope;
  switch (event.type) {
    case "message.created": {
      const { message } = event;
      if (!isOurs(store, message.userId) || message.call || message.poll) return [];
      const author = store.people.get(message.userId)!;
      return [
        { type: "person", person: personWireOf(author) },
        { type: "message", message: messageWireOf(store, link, message) },
      ];
    }
    case "message.updated": {
      if (event.previewsOnly || event.pollOnly) return [];
      const { message } = event;
      if (!isOurs(store, message.userId) || cameFromPeer(store, link, message.id)) return [];
      return [
        {
          type: "edited",
          id: message.id,
          text: textOut(store, link.peer_workspace_id!, message.text),
          editedAt: message.editedAt ?? Date.now(),
        },
      ];
    }
    case "message.deleted":
      if (cameFromPeer(store, link, event.messageId)) return [];
      return [{ type: "deleted", id: event.messageId }];
    case "reaction.added":
    case "reaction.removed": {
      if (!isOurs(store, event.userId)) return [];
      const person = store.people.get(event.userId)!;
      return [
        { type: "person", person: personWireOf(person) },
        {
          type: "reaction",
          messageId: messageIdOut(store, link, event.messageId),
          userId: event.userId,
          emoji: event.emoji,
          on: event.type === "reaction.added",
        },
      ];
    }
    case "member.joined": {
      if (!isOurs(store, event.userId)) return [];
      const person = store.people.get(event.userId)!;
      return [
        { type: "person", person: personWireOf(person) },
        { type: "joined", userId: event.userId },
      ];
    }
    case "member.left":
      if (!isOurs(store, event.userId)) return [];
      return [{ type: "left", userId: event.userId }];
    default:
      return [];
  }
}
