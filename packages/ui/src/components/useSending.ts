import { useEffect, useRef, useState } from "react";
import type { GifChoice, ID } from "@ownbase/protocol";
import { OUTBOX_LIMIT, quoteOf, type SendAnswer } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { cancelReply, type ReplyTarget } from "../lib/replyTarget.js";

const OUTBOX_FULL = `${OUTBOX_LIMIT} messages are already waiting to send. You can send this one once they go out, or after you discard some.`;

interface Options {
  channelId: ID;
  threadRootId?: ID;
  draftKey: string;
  scope: unknown;
  /** The message the next send answers in place. */
  replyTarget: ReplyTarget | undefined;
}

/**
 * What every send from one composer shares, be it words, a voice message or a
 * GIF: slowmode's wait, the reply it is, whether the channel sees it too, and
 * why the last one was not taken.
 */
export function useSending({ channelId, threadRootId, draftKey, scope, replyTarget }: Options) {
  const client = useClient();
  /** Why the last send was not taken, while the draft waits in the box. */
  const [refusal, refuse] = useState<string | null>(null);
  /** Replies only: also show this one in the channel's own timeline. */
  const [alsoToChannel, setAlsoToChannel] = useState(false);
  /** Slowmode's, once fetched: whether the next message waits, saying how long if so. */
  const slowHold = useRef<() => boolean>(null);

  // A new conversation starts with nothing said and nothing chosen.
  useEffect(() => {
    refuse(null);
    setAlsoToChannel(false);
  }, [client, draftKey, scope]);

  /**
   * Slowmode's wait, then off as a reply when there is one, or a refusal said
   * in the box. The answer, unless refused.
   */
  function dispatch(
    words: string,
    files: File[],
    refused: string,
    held = true,
    gif?: GifChoice,
  ): Exclude<SendAnswer, { kind: "refused" }> | null {
    if (held && slowHold.current?.()) return null;
    const answer = client.send(channelId, words, {
      threadRootId,
      files,
      gif,
      alsoSendToChannel: alsoToChannel,
      ...(replyTarget ? { replyTo: quoteOf(replyTarget.message, replyTarget.ping) } : {}),
    });
    if (answer.kind === "refused") {
      refuse(answer.reason === "outbox_full" ? OUTBOX_FULL : refused);
      return null;
    }
    // A command the app runs itself has sent nothing.
    if (answer.kind === "in_app") return answer;
    refuse(null);
    // A deliberate choice per reply, not a mode to get stuck in.
    setAlsoToChannel(false);
    cancelReply(client, draftKey);
    return answer;
  }

  return { refusal, refuse, alsoToChannel, setAlsoToChannel, slowHold, dispatch };
}

/** Keeps a sent message's words in the box until the device has the send itself (GL-02). */
export function useKeptSend(draftKey: string) {
  const client = useClient();
  /**
   * A send whose words this box keeps until the device has them: its draft
   * key, so a send from another conversation is never cleared here.
   */
  const [saving, setSaving] = useState<{ draftKey: string; nonce: string } | null>(null);
  /** The conversation this box writes to now, for a send that settles later. */
  const currentDraftKey = useRef(draftKey);
  currentDraftKey.current = draftKey;

  return {
    /**
     * This box's words wait for the device, so typing is refused. Not by making
     * the box read only: a phone drops its keyboard from a read-only box, and it
     * stays down once the box takes typing again.
     */
    held: saving?.draftKey === draftKey,
    /** Holds `words` until the send is `kept`; `onKept` only if the box still shows them. */
    hold<Outcome>(
      nonce: string,
      kept: Promise<Outcome>,
      words: string,
      onKept: (outcome: Outcome) => void,
    ) {
      setSaving({ draftKey, nonce });
      void kept.then((outcome) => {
        setSaving((now) => (now?.nonce === nonce ? null : now));
        if (draftKey === currentDraftKey.current) return onKept(outcome);
        // The conversation changed meanwhile: its draft still goes with the send.
        if (client.state.drafts[draftKey]?.trim() === words) client.setDraft(draftKey, "");
      });
    },
  };
}
