import { MISSING_ATTACHMENTS, type PendingMessage } from "@ownbase/client-core";
import { useEffect, useState } from "react";
import { useClient } from "../context.js";
import { useConnectionDown } from "../lib/online.js";

/**
 * How long a send stays failed before a screen reader hears so. Sends lost
 * while the connection was down read as failed for a moment as they go again
 * once it is back; those should not each say "Not sent." aloud.
 */
export const FAILURE_ALERT_MS = 1000;

/**
 * Fades a message still on its way, all but its status line, which stays at
 * full strength so "Not sent" and its buttons can be read. Goes on the element
 * that holds `PendingStatus`; anything else in it must be an element.
 */
export const FADED_UNTIL_SENT = "[&>:not([data-pending-status])]:opacity-60";

/**
 * Where a message on its way is, in the same words in a conversation and in
 * a thread: sending, uploading with a way to stop, or why it did not go with
 * Retry and Discard.
 */
export function PendingStatus({ pending }: { pending: PendingMessage }) {
  const client = useClient();
  const down = useConnectionDown();
  // Lost on the way while the connection is down: it goes by itself once it
  // is back, so it waits quietly rather than as an error. One whose files are
  // gone never goes by itself.
  const waiting =
    pending.failed &&
    !pending.refused &&
    down !== null &&
    pending.failureReason !== MISSING_ATTACHMENTS;
  const alert = useFailureAlert(pending.failed && !waiting);
  if (waiting)
    return (
      <span data-pending-status className="ml-2 text-[12px] text-ink-faint">
        Waiting for the connection… ·{" "}
        <button
          className="underline hover:text-ink"
          onClick={() => client.discardSend(pending.nonce)}
        >
          Discard
        </button>
      </span>
    );
  if (pending.failed)
    return (
      <span data-pending-status className="ml-2 text-[12px] text-alert">
        {/* Made again as an alert once the failure has held, so it is read out once. */}
        <span key={alert ? "alert" : "quiet"} role={alert ? "alert" : undefined}>
          {pending.failureReason ?? "Not sent."}
        </span>{" "}
        <button className="underline" onClick={() => client.retrySend(pending.nonce)}>
          Retry
        </button>{" "}
        ·{" "}
        <button className="underline" onClick={() => client.discardSend(pending.nonce)}>
          Discard
        </button>
      </span>
    );
  const uploading =
    pending.attachments.length > 0 && pending.uploadProgress !== null && pending.uploadProgress < 1;
  if (uploading)
    return (
      <span data-pending-status className="ml-2 text-[12px] text-ink-faint">
        Uploading… ·{" "}
        <button
          className="underline hover:text-ink"
          onClick={() => client.discardSend(pending.nonce)}
          aria-label="Cancel sending this message"
        >
          Cancel
        </button>
      </span>
    );
  return (
    <span data-pending-status className="ml-2 text-[12px] text-ink-faint">
      Sending…
    </span>
  );
}

/** Whether a failure shown now has held long enough to be said aloud. */
function useFailureAlert(failed: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    setHeld(false);
    if (!failed) return;
    const timer = setTimeout(() => setHeld(true), FAILURE_ALERT_MS);
    return () => clearTimeout(timer);
  }, [failed]);
  return failed && held;
}
