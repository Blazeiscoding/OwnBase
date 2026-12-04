import { Suspense, lazy, type ComponentProps } from "react";
import { messageParts } from "./GifSlot.js";
import type { ForwardCard } from "./ForwardCard.js";

const LazyForwardCard = lazy(() =>
  messageParts.load().then((module) => ({ default: module.ForwardCard })),
);

/** The message a forward passes on (E1), fetched with the other parts only some messages carry. */
export function ForwardSlot(props: ComponentProps<typeof ForwardCard>) {
  const Card = messageParts.loaded()?.ForwardCard ?? LazyForwardCard;
  return (
    <Suspense fallback={null}>
      <Card {...props} />
    </Suspense>
  );
}
