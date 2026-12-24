import { Fragment, useState, type ReactNode } from "react";
import {
  TOOLBAR,
  actionIcon,
  actionLabel,
  messageAction,
  moreItems,
  type MessageActionContext,
} from "../lib/messageActions.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import { Tooltip } from "./Tooltip.js";

/** The three reactions most messages get; the picker has the rest. */
const QUICK_REACTIONS = ["👍", "❤️", "😂"];

/**
 * When a message row has its toolbar. `away`: a dialog opened from the row has
 * the pointer and focus for now. The toolbar stays meanwhile, as it does for
 * its own menu, so focus has its button to come back to.
 */
export function useMessageToolbar(away: boolean) {
  // The toolbar shows on hover; while its menu is open it stays, so the menu
  // has a trigger to hang from and focus has somewhere to return to.
  const [moreOpen, setMoreOpen] = useState(false);
  /**
   * The pointer is on this row, or focus is in it, or its menu was opened:
   * only then is the toolbar made. It shows by the stylesheet, on hover and on
   * focus, as before; this only spares the rows nobody is pointing at their
   * nine buttons and six icons each, which was two thirds of every row and of
   * what a long conversation held.
   */
  const [reached, setReached] = useState(false);
  const kept = moreOpen || away;
  return {
    drawn: reached || kept,
    moreOpen,
    onMore(open: boolean) {
      setMoreOpen(open);
      // Kept while the menu takes the pointer and focus away, and for
      // focus to come back to when it closes.
      if (open) setReached(true);
    },
    /** For the row itself. */
    rowProps: {
      onPointerEnter(event: React.PointerEvent) {
        // A finger has no hover, and its actions are in the menu of their own.
        if (event.pointerType !== "touch") setReached(true);
      },
      onPointerLeave(event: React.PointerEvent) {
        if (kept || event.currentTarget.contains(document.activeElement)) return;
        setReached(false);
      },
      onFocus: () => setReached(true),
      onBlur(event: React.FocusEvent) {
        // Focus going elsewhere in the row, or the pointer still here, keeps it.
        if (kept || event.currentTarget.contains(event.relatedTarget)) return;
        if (!event.currentTarget.matches(":hover")) setReached(false);
      },
    },
  };
}

/** The buttons over a message's corner while it is pointed at or focused. */
export function MessageToolbar({
  actions,
  reacted,
  onReact,
  moreOpen,
  onMore,
}: {
  actions: MessageActionContext;
  reacted: (emoji: string) => boolean;
  onReact: (emoji: string) => void;
  moreOpen: boolean;
  onMore: (open: boolean) => void;
}) {
  return (
    <div
      className={`message-toolbar surface-float absolute -top-4 right-4 z-10 max-w-[calc(100%-32px)] items-center gap-px overflow-x-auto rounded-lg p-0.5 ${
        moreOpen ? "flex" : "hidden group-hover:flex group-focus-within:flex"
      }`}
    >
      {QUICK_REACTIONS.map((e) => (
        <ToolbarButton
          key={e}
          label={e}
          title={`React with ${e}`}
          pressed={reacted(e)}
          onClick={() => onReact(e)}
        />
      ))}
      {TOOLBAR.map(messageAction)
        .filter((a) => a.available(actions))
        .map((a, i) => (
          <Fragment key={a.id}>
            <ToolbarButton
              label={<Icon name={actionIcon(a, actions)} size={18} strokeWidth={2} />}
              title={a.title ?? actionLabel(a, actions)}
              keys={a.key}
              active={a.id === "save" && actions.saved}
              onClick={(event) => a.run(actions, event.shiftKey)}
            />
            {/* The reactions, then a line, then the rest. */}
            {i === 0 && <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-edge" />}
          </Fragment>
        ))}
      <Menu
        label="More actions"
        triggerLabel="More actions"
        triggerContent={<Icon name="dots" size={18} strokeWidth={2} />}
        tooltip="More actions"
        items={moreItems(actions)}
        // Wide enough that "Mark unread from this message" stays whole on one
        // line with its U keycap beside it (272 cut it to "…this me…").
        width={300}
        onOpenChange={onMore}
        triggerClassName="icon-live flex size-7 items-center justify-center rounded-md text-ink-dim transition-colors hover:bg-ink/[0.08] hover:text-ink"
      />
    </div>
  );
}

function ToolbarButton(props: {
  label: ReactNode;
  title?: string;
  /** The key that does the same while the message has focus. */
  keys?: string;
  active?: boolean;
  /** For a toggle, whether it is on, as the reaction it adds already being yours. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: (event: React.MouseEvent) => void;
}) {
  const button = (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      aria-label={props.title}
      aria-pressed={props.pressed}
      // One colour or the other: of two text colours on one element, the stylesheet's order picks.
      className={`icon-live flex size-7 items-center justify-center rounded-md text-[15px] transition-colors hover:bg-ink/[0.08] disabled:opacity-40 ${
        props.active ? "text-copper" : "text-ink-dim hover:text-ink"
      }`}
    >
      {props.label}
    </button>
  );
  return props.title ? (
    <Tooltip label={props.title} keys={props.keys}>
      {button}
    </Tooltip>
  ) : (
    button
  );
}
