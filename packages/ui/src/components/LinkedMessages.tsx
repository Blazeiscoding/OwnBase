import { Suspense, lazy, useMemo, useState } from "react";
import type { FileMeta, ID, Message } from "@ownbase/protocol";
import { linkedMessages } from "../lib/linkedMessages.js";
import { messageParts } from "./GifSlot.js";
import { useOwnAddress } from "./ShareableServer.js";

const LazyCard = lazy(() =>
  messageParts.load().then((module) => ({ default: module.LinkedMessageCard })),
);

/**
 * The messages a message links to, each in a card under its words, as Slack
 * shows a link to a message: who wrote it, when, what it says and where.
 * Each reader's own copy is asked for, so one in a conversation the reader
 * cannot see shows nothing, and neither does one deleted since.
 */
export function LinkedMessages(props: {
  message: Pick<Message, "id" | "text">;
  onOpenImage?: (file: FileMeta, gallery?: FileMeta[]) => void;
  onChannelClick?: (id: ID) => void;
}) {
  const ours = useOwnAddress();
  const { id, text } = props.message;
  const targets = useMemo(
    () => linkedMessages(text, ours).filter((target) => target.messageId !== id),
    [text, id, ours],
  );
  // Each card asks the server for its message anyway, so its code comes with
  // the answer. Chosen once: a swap would start over any file it shows.
  const [LinkedMessageCard] = useState(() => messageParts.loaded()?.LinkedMessageCard ?? LazyCard);
  if (targets.length === 0) return null;
  return (
    <Suspense fallback={null}>
      {targets.map((target) => (
        <LinkedMessageCard
          key={target.messageId}
          target={target}
          onOpenImage={props.onOpenImage}
          onChannelClick={props.onChannelClick}
        />
      ))}
    </Suspense>
  );
}
