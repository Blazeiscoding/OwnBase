import { useCallback, useEffect, useRef } from "react";
import type React from "react";

const MESSAGE = '[role="article"]';
const CONTROL = "a[href], button, input, select, textarea, [tabindex]";
/** Marks a control this hook took out of the Tab order, so it can put it back. */
const TAKEN = "data-roving-out";

type Move = (messages: HTMLElement[], at: number) => HTMLElement | undefined;

/** The keys of a list of messages, as the shortcut sheet shows them, and where each moves to. */
export const MESSAGE_LIST_KEYS: readonly {
  key: string;
  label: string;
  describe: string;
  to?: Move;
}[] = [
  { key: "ArrowUp", label: "↑", describe: "Previous message", to: (all, at) => all[at - 1] },
  { key: "ArrowDown", label: "↓", describe: "Next message", to: (all, at) => all[at + 1] },
  { key: "Home", label: "Home", describe: "First message", to: (all) => all[0] },
  { key: "End", label: "End", describe: "Last message", to: (all) => all.at(-1) },
  { key: "Enter", label: "Enter", describe: "Go to the message's buttons" },
  { key: "Escape", label: "Esc", describe: "Go back to the message, or cancel an edit" },
];

/** Puts one control in the Tab order, with its message, or takes it out. */
function setControl(control: HTMLElement, inOrder: boolean) {
  if (inOrder) {
    if (control.hasAttribute(TAKEN)) {
      control.removeAttribute(TAKEN);
      control.removeAttribute("tabindex");
    }
  } else if (!control.hasAttribute("tabindex")) {
    // A control with its own tabindex manages itself.
    control.setAttribute(TAKEN, "");
    control.tabIndex = -1;
  }
}
/** Puts a message and its controls in the Tab order, or takes them out. */
function place(message: HTMLElement, isCurrent: boolean) {
  message.tabIndex = isCurrent ? 0 : -1;
  for (const control of message.querySelectorAll<HTMLElement>(CONTROL))
    setControl(control, isCurrent);
}

/**
 * Makes a list of messages one Tab stop. Only the current message, the
 * newest until somebody moves, is in the Tab order, with its own controls; the
 * others and theirs are left out, so Tab passes the list in a few presses
 * rather than hundreds. ArrowUp and ArrowDown move between messages, Home and
 * End go to the first and last, Enter goes into a message's actions, and Escape
 * comes back out to the message.
 *
 * Controls stay where they are for a pointer and a screen reader's reading
 * cursor; only sequential Tab order changes.
 */
export function useRovingMessages(list: React.RefObject<HTMLElement | null>) {
  const current = useRef<HTMLElement | null>(null);
  /** Until somebody has been in the list, its Tab stop follows the newest message. */
  const chosen = useRef(false);

  const apply = useCallback(() => {
    const root = list.current;
    if (!root) return;
    const messages = [...root.querySelectorAll<HTMLElement>(MESSAGE)];
    if (!chosen.current || !current.current || !root.contains(current.current))
      current.current = messages.at(-1) ?? null;
    for (const message of messages) place(message, message === current.current);
  }, [list]);

  /** Makes `next` the list's Tab stop, changing only it and the one before. */
  const moveTo = useCallback((next: HTMLElement | null) => {
    const was = current.current;
    current.current = next;
    if (was === next) return;
    if (was?.isConnected) place(was, false);
    if (next) place(next, true);
  }, []);

  /**
   * What changed in the list: the messages and controls added, and the newest
   * message when it is the Tab stop. A full pass over every message and its
   * controls on each change cost a message arriving, a reaction or the
   * pointer reaching a message (which makes its toolbar) more than drawing it.
   */
  const update = useCallback(
    (records: MutationRecord[]) => {
      const root = list.current;
      if (!root) return;
      let next = current.current;
      // The Tab stop left with what it was in, as on opening another
      // conversation: most of the list is new, and one pass over it is cheaper.
      if (!next || !root.contains(next)) {
        apply();
        return;
      }
      const messages = new Set<HTMLElement>();
      const parts: [HTMLElement, HTMLElement][] = [];
      for (const record of records)
        for (const added of record.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE || !root.contains(added)) continue;
          const node = added as HTMLElement;
          const owner = node.closest<HTMLElement>(MESSAGE);
          if (owner === node) messages.add(node);
          else if (owner) parts.push([node, owner]);
          else
            for (const message of node.querySelectorAll<HTMLElement>(MESSAGE))
              messages.add(message);
        }
      // Until somebody has been in the list, the Tab stop follows the newest.
      if (!chosen.current)
        for (const message of messages)
          if (next.compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING)
            next = message;
      for (const message of messages) place(message, message === next);
      for (const [node, owner] of parts) {
        // A message placed whole above has its new controls placed with it.
        if (messages.has(owner)) continue;
        const inOrder = owner === next;
        if (node.matches(CONTROL)) setControl(node, inOrder);
        for (const control of node.querySelectorAll<HTMLElement>(CONTROL))
          setControl(control, inOrder);
      }
      moveTo(next);
    },
    [list, apply, moveTo],
  );

  // Messages arrive, leave and change without this list rendering again.
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    apply();
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [list, apply, update]);

  const onFocus = useCallback(
    (event: React.FocusEvent) => {
      const message = (event.target as HTMLElement).closest<HTMLElement>(MESSAGE);
      if (!message) return;
      chosen.current = true;
      moveTo(message);
    },
    [moveTo],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement;
      const message = target.closest<HTMLElement>(MESSAGE);
      const root = list.current;
      if (!message || !root) return;
      if (target !== message) {
        // Out of a message's controls, back to the message.
        if (event.key === "Escape") {
          event.preventDefault();
          message.focus();
        }
        return;
      }
      if (event.key === "Enter") {
        const action = message.querySelector<HTMLElement>(".message-toolbar button");
        if (!action) return;
        event.preventDefault();
        action.focus();
        return;
      }
      const move = MESSAGE_LIST_KEYS.find((k) => k.key === event.key)?.to;
      if (!move) return;
      event.preventDefault();
      const messages = [...root.querySelectorAll<HTMLElement>(MESSAGE)];
      const next = move(messages, messages.indexOf(message));
      if (!next) return;
      next.focus();
      next.scrollIntoView?.({ block: "nearest" });
    },
    [list],
  );

  return { onFocus, onKeyDown };
}
