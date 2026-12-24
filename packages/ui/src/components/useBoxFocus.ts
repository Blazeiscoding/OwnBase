import { useEffect, useRef, type RefObject } from "react";
import type { ReplyTarget } from "../lib/replyTarget.js";

/** Brings focus to a composer's box as its conversation opens and as Reply is chosen. */
export function useBoxFocus(
  box: RefObject<HTMLTextAreaElement | null>,
  draftKey: string,
  replyTarget: ReplyTarget | undefined,
  /** The box is disabled, so it cannot take focus. */
  blocked: boolean,
  autoFocus?: boolean,
) {
  // The box is disabled until its saved scheduling state has loaded, and a
  // disabled box refuses focus. Signing in, or opening a thread, used to leave
  // focus nowhere or on the button pressed. So a refused request waits, holding
  // what had focus then, and is granted once the box can take it, unless
  // somebody has moved on meanwhile.
  const focusWanted = useRef<Element | null | undefined>(undefined);
  useEffect(() => {
    if (!autoFocus) return;
    const before = document.activeElement;
    box.current?.focus();
    focusWanted.current = document.activeElement === box.current ? undefined : before;
  }, [box, autoFocus, draftKey]);

  // Choosing Reply, even again on the same message, brings the box to hand.
  const replyAsked = replyTarget ? `${replyTarget.message.id}:${replyTarget.asked}` : null;
  useEffect(() => {
    if (replyAsked) box.current?.focus();
  }, [box, replyAsked]);

  useEffect(() => {
    if (blocked || focusWanted.current === undefined) return;
    const before = focusWanted.current;
    focusWanted.current = undefined;
    const now = document.activeElement;
    if (!now || now === document.body || now === before) box.current?.focus();
  }, [box, blocked]);
}
