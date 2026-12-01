import type { ID, Message } from "@ownbase/protocol";
import type { FastifyBaseLogger } from "fastify";
import type { Mutate } from "../core/commit.js";
import type { Posting } from "../messages/posting.js";
import type { Store } from "../store.js";
import type { LinkRow } from "./store.js";
import { textIn } from "./text.js";
import type { MessageWire, PersonWire, WireEvent } from "./wire.js";

/**
 * Applies what the other server of a shared channel sends (K32) to this
 * server's copy, one change at a time, in the order it was made there.
 *
 * The other server speaks only for its own people. A change naming someone
 * of this workspace as its author, or a message of this workspace as the one
 * to edit or delete, is ignored. Every change goes through the same writes a
 * change made here does, so everyone here is told of it in the usual way.
 */

export interface ApplyDeps {
  store: Store;
  mutate: Mutate;
  posting: Posting;
  updateMessage(existing: Message, text: string): Message;
  removeMessage(existing: Message): void;
  log: FastifyBaseLogger;
  /** Brings a message's files over from the other server, giving this server's file ids. */
  fetchFiles(link: LinkRow, message: MessageWire, authorId: ID): Promise<ID[]>;
  /** Told of each person copied or brought up to date, to bring their picture over. */
  personCopied(link: LinkRow, person: PersonWire, userId: ID): void;
}

export function createApply(deps: ApplyDeps) {
  const { store, mutate, posting } = deps;

  /** This server's copy of someone from there, made or brought up to date. */
  const upsertPerson = (link: LinkRow, person: PersonWire): ID =>
    mutate((emit) => {
      const { user, created } = store.sharing.upsertPerson(
        link.peer_workspace_id!,
        link.peer_name,
        person,
      );
      emit({ type: created ? "user.joined" : "user.updated", user });
      deps.personCopied(link, person, user.id);
      return user.id;
    });

  /** This server's id for a person from there, if it has one. */
  const personHere = (link: LinkRow, wireId: string): ID | null => {
    if (wireId.startsWith("~")) return null; // They speak only for their own people.
    const local = store.sharing.localId(link.peer_workspace_id!, "user", wireId);
    return local && store.sharing.peerOf(local) === link.peer_workspace_id ? local : null;
  };

  /**
   * This server's id for a message the other side names: one of this
   * server's (`~X`) or one of theirs it already has, either way in the link's
   * channel. Null when there is none here.
   */
  const messageHere = (link: LinkRow, wireId: string): Message | null => {
    const id = wireId.startsWith("~")
      ? wireId.slice(1)
      : store.sharing.localId(link.peer_workspace_id!, "message", wireId);
    if (!id) return null;
    const message = store.messages.get(id);
    return message && message.channelId === link.channel_id ? message : null;
  };

  /** Their message as it is here, when it came from there. */
  const theirMessageHere = (link: LinkRow, wireId: string): Message | null =>
    wireId.startsWith("~") ? null : messageHere(link, wireId);

  const ensureMember = (link: LinkRow, userId: ID): void =>
    mutate((emit) => {
      if (store.channels.addMember(link.channel_id!, userId))
        emit({ type: "member.joined", channelId: link.channel_id!, userId });
    });

  const applyMessage = async (link: LinkRow, wire: MessageWire): Promise<void> => {
    const peer = link.peer_workspace_id!;
    if (store.sharing.localId(peer, "message", wire.id)) return; // Already here.
    const authorId = personHere(link, wire.userId);
    if (!authorId) return;
    ensureMember(link, authorId);
    const root = wire.threadRootId ? messageHere(link, wire.threadRootId) : null;
    // A reply whose thread is not here (removed, or from before the sharing) shows in the channel.
    const threadRootId = root && root.threadRootId === null ? root.id : null;
    // What it answers, if that is still something it may answer where it lands.
    const target = wire.replyToId ? messageHere(link, wire.replyToId) : null;
    const replyTo =
      target &&
      (threadRootId
        ? target.id === threadRootId || target.threadRootId === threadRootId
        : target.threadRootId === null || target.broadcast)
        ? target
        : null;
    const fileIds = wire.files.length > 0 ? await deps.fetchFiles(link, wire, authorId) : [];
    // The link may have ended while the files came.
    if (store.sharing.get(link.id)?.state !== "active") return;
    let text = textIn(store, peer, wire.text);
    const missing = wire.files.length - fileIds.length;
    if (missing > 0)
      text = [
        text,
        missing === 1
          ? "_A file that could not be copied here._"
          : `_${missing} files that could not be copied here._`,
      ]
        .filter((part) => part.trim())
        .join("\n");
    if (!text.trim() && fileIds.length === 0 && !wire.gif) return;
    const message = posting.post({
      poster: { kind: "remote", userId: authorId },
      channelId: link.channel_id!,
      text,
      threadRootId,
      nonce: `shared:${peer}:${wire.id}`.slice(0, 200),
      fileIds,
      broadcast: threadRootId !== null && wire.broadcast,
      replyToId: replyTo?.id ?? null,
      replyPing: true,
      gif: wire.gif ?? null,
    });
    store.sharing.map(peer, "message", wire.id, message.id);
  };

  const applyOne = async (link: LinkRow, event: WireEvent): Promise<void> => {
    switch (event.type) {
      case "person":
        upsertPerson(link, event.person);
        return;
      case "joined": {
        const userId = personHere(link, event.userId);
        if (userId) ensureMember(link, userId);
        return;
      }
      case "left": {
        const userId = personHere(link, event.userId);
        if (!userId) return;
        mutate((emit) => {
          if (store.channels.removeMember(link.channel_id!, userId))
            emit({ type: "member.left", channelId: link.channel_id!, userId });
        });
        return;
      }
      case "message":
        await applyMessage(link, event.message);
        return;
      case "edited": {
        const existing = theirMessageHere(link, event.id);
        if (!existing || existing.text === textIn(store, link.peer_workspace_id!, event.text))
          return;
        deps.updateMessage(existing, textIn(store, link.peer_workspace_id!, event.text));
        return;
      }
      case "deleted": {
        const existing = theirMessageHere(link, event.id);
        if (existing) deps.removeMessage(existing);
        return;
      }
      case "reaction": {
        const message = messageHere(link, event.messageId);
        const userId = personHere(link, event.userId);
        if (!message || !userId) return;
        const emoji = event.emoji.slice(0, 64);
        mutate((emit) => {
          const changed = event.on
            ? store.messages.addReaction(message.id, userId, emoji)
            : store.messages.removeReaction(message.id, userId, emoji);
          if (changed)
            emit({
              type: event.on ? "reaction.added" : "reaction.removed",
              channelId: message.channelId,
              messageId: message.id,
              emoji,
              userId,
            });
        });
        return;
      }
    }
  };

  /**
   * Applies one change. One that cannot be applied, such as a message kept
   * for the records being deleted there, is skipped and logged: it must not
   * hold up every change after it.
   */
  return async (link: LinkRow, event: WireEvent): Promise<void> => {
    try {
      await applyOne(link, event);
    } catch (err) {
      deps.log.warn(
        { err, linkId: link.id, change: event.type },
        "skipped a change from the other server of a shared channel",
      );
    }
  };
}
