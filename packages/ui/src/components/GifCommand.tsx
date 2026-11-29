import { useEffect, useRef, useState } from "react";
import type { GifChoice, GifResult } from "@ownbase/protocol";
import { gifSearchFor } from "@ownbase/client-core/gifs";
import { useClient } from "../context.js";
import { buttonClass } from "./Button.js";
import { GifImage } from "./GifImage.js";
import { choiceOf } from "./GifPicker.js";

/**
 * What `/gif words` shows before anything is sent (K21), as Slack's Giphy
 * app does: one GIF for the words, Shuffle for another, then Send or Cancel.
 * Only the person who typed it sees it. Send takes focus, so Enter sends it.
 */
export function GifCommand({
  words,
  send,
  onClose,
}: {
  /** What to look for; none for what is popular now. */
  words: string;
  /** Sends a GIF as the composer sends anything; false when it was not sent. */
  send: (gif: GifChoice) => boolean;
  /** Closes it, saying whether a GIF was sent. */
  onClose: (sent: boolean) => void;
}) {
  const client = useClient();
  const [gifs, setGifs] = useState<GifResult[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const sendButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    void gifSearchFor(client)
      .find(words, undefined, controller.signal)
      .then((answer) => {
        if (controller.signal.aborted) return;
        setBusy(false);
        if ("problem" in answer) return setProblem(answer.problem);
        if (answer.gifs.length === 0)
          return setProblem(
            words ? `No GIFs matched "${words}". Try other words.` : "No GIFs to show yet.",
          );
        setGifs(answer.gifs);
        setNext(answer.next);
        setAt(0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [client, words]);

  useEffect(() => {
    if (!busy && !problem) sendButton.current?.focus();
  }, [busy, problem]);

  async function shuffle() {
    if (at + 1 < gifs.length) return setAt(at + 1);
    if (!next) return setAt(0);
    setBusy(true);
    const answer = await gifSearchFor(client).find(words, next);
    setBusy(false);
    if ("problem" in answer || answer.gifs.length === 0) return setAt(0);
    setGifs((shown) => [...shown, ...answer.gifs]);
    setNext(answer.next);
    setAt(gifs.length);
  }

  const shown = gifs[at];
  const label = words ? `GIF for "${words}"` : "A popular GIF";
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape from its buttons cancels it
    <div
      role="group"
      aria-label={label}
      className="mb-2 max-w-lg rounded-xl border border-edge bg-ground p-3"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose(false);
        }
      }}
    >
      <p className="text-[13px] text-ink-dim">
        Only you can see this. <span className="font-medium text-ink">/gif {words}</span>
      </p>
      {problem ? (
        <p role="alert" className="mt-2 text-sm text-ink">
          {problem}
        </p>
      ) : shown ? (
        <GifImage key={shown.id} gif={shown} />
      ) : (
        <p role="status" className="mt-2 text-sm text-ink-faint">
          Finding a GIF…
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {!problem && (
          <button
            ref={sendButton}
            type="button"
            aria-disabled={!shown || busy || undefined}
            onClick={() => shown && !busy && send(choiceOf(shown)) && onClose(true)}
            className={buttonClass("primary")}
          >
            Send
          </button>
        )}
        {!problem && (
          <button
            type="button"
            aria-disabled={!shown || busy || undefined}
            onClick={() => shown && !busy && void shuffle()}
            className={buttonClass("secondary")}
          >
            Shuffle
          </button>
        )}
        <button type="button" onClick={() => onClose(false)} className={buttonClass("secondary")}>
          Cancel
        </button>
      </div>
    </div>
  );
}
