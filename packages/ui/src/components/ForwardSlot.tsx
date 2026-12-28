import { Suspense, lazy, useState, type ComponentProps } from "react";
import { messageParts } from "./GifSlot.js";
import type { ForwardCard } from "./ForwardCard.js";

const LazyForwardCard = lazy(() =>
  messageParts.load().then((module) => ({ default: module.ForwardCard })),
);

/** The message a forward passes on (E1), fetched with the other parts only some messages carry. */
export function ForwardSlot(props: ComponentProps<typeof ForwardCard>) {
  // Chosen once: a swap would start over any file it shows.
  const [Card] = useState(() => messageParts.loaded()?.ForwardCard ?? LazyForwardCard);
  return (
    <Suspense fallback={null}>
      <Card {...props} />
    </Suspense>
  );
}
