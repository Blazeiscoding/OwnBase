import { lazy, Suspense } from "react";
import type { Message } from "@ownbase/protocol";
import { ErrorBoundary } from "./ErrorBoundary.js";

// Editing a sent message is now and then, so the editor loads on first use.
const MessageEditor = lazy(() =>
  import("./MessageEditor.js").then((module) => ({ default: module.MessageEditor })),
);

/** A message's editor, in place of its words. */
export function EditorSlot({
  message,
  onClose,
  onCancel,
}: {
  message: Message;
  onClose: () => void;
  /** Gives up on an editor that could not load. */
  onCancel: () => void;
}) {
  return (
    <ErrorBoundary
      fallback={
        <p role="alert" className="mt-1 text-sm text-ink-dim">
          The editor could not load. Reload the app to try again.{" "}
          <button className="font-medium text-ink underline" onClick={onCancel}>
            Cancel
          </button>
        </p>
      }
    >
      <Suspense
        fallback={
          <p role="status" className="mt-1 text-sm text-ink-faint">
            Opening the editor…
          </p>
        }
      >
        <MessageEditor message={message} onClose={onClose} />
      </Suspense>
    </ErrorBoundary>
  );
}
