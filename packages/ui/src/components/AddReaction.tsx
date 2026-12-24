import { lazy, Suspense, useState, type ComponentProps } from "react";
import { preloadable } from "../lib/preloadable.js";
import { Dialog } from "./Dialog.js";
import { ErrorBoundary } from "./ErrorBoundary.js";

// A reaction beyond the three the toolbar offers: its picker is fetched as the
// workspace opens, and drawn directly once here, not after a loading state.
const reactionPicker = preloadable(() => import("./ReactionPicker.js"));
const LazyReactionPicker = lazy(() =>
  reactionPicker.load().then((module) => ({ default: module.ReactionPicker })),
);

/** The picker for any reaction, over the message it is for. */
export function AddReaction(props: ComponentProps<typeof LazyReactionPicker>) {
  // Chosen once: a swap would start its search over.
  const [Loaded] = useState(() => reactionPicker.loaded()?.ReactionPicker ?? LazyReactionPicker);
  return (
    <ErrorBoundary
      fallback={
        <Dialog title="Add a reaction" onClose={props.onClose}>
          <p role="alert" className="text-sm text-ink-dim">
            The emoji picker could not load. Reload the app to try again.
          </p>
        </Dialog>
      }
    >
      <Suspense fallback={null}>
        <Loaded {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
