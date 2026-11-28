import { Suspense, lazy } from "react";
import { gifDisplaySize, type GifChoice, type ID, type MessageGif } from "@ownbase/protocol";

// Fetched the first time a GIF is shown, which a workspace without GIFs never does.
const GifImage = lazy(() => import("./GifImage.js").then((m) => ({ default: m.GifImage })));

/** A message's GIF (K21), its room kept at its size while the part that draws it arrives. */
export function GifSlot({ gif, messageId }: { gif: MessageGif | GifChoice; messageId?: ID }) {
  const { width, height } = gifDisplaySize(gif);
  return (
    <Suspense
      fallback={
        <div
          className="mt-1 max-w-full rounded-lg bg-ink/[0.04]"
          style={{ width, aspectRatio: `${width} / ${height}` }}
        />
      }
    >
      <GifImage gif={gif} messageId={messageId} />
    </Suspense>
  );
}
