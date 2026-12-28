import { Suspense, lazy, useState } from "react";
import type { GifChoice, ID, MessageGif } from "@ownbase/protocol";
import { preloadable } from "../lib/preloadable.js";

/** What only some messages carry: fetched as the workspace opens, drawn directly once here. */
export const messageParts = preloadable(() => import("./MessageParts.js"));
export const LazyCallNote = lazy(() =>
  messageParts.load().then((module) => ({ default: module.CallNote })),
);
const LazyGifImage = lazy(() =>
  messageParts.load().then((module) => ({ default: module.GifImage })),
);

/** A message's GIF (K21). */
export function GifSlot({ gif, messageId }: { gif: MessageGif | GifChoice; messageId?: ID }) {
  // Chosen once: a swap would load it again.
  const [GifImage] = useState(() => messageParts.loaded()?.GifImage ?? LazyGifImage);
  // The part is usually here, fetched as the workspace opened; until then, nothing.
  return (
    <Suspense fallback={null}>
      <GifImage gif={gif} messageId={messageId} />
    </Suspense>
  );
}
