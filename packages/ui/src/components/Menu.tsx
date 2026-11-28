import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import { preloadable } from "../lib/preloadable.js";

type Panel = (typeof import("./MenuPanel.js"))["MenuPanel"];
/**
 * The open menu is out of the first download. It is fetched as the workspace
 * opens, or when a menu is first opened, and drawn directly from then on.
 */
const menuPanel = preloadable<Panel>(() =>
  import("./MenuPanel.js").then((module) => module.MenuPanel),
);
export const loadMenuPanel = menuPanel.load;

export interface MenuItem {
  id: string;
  label: string;
  /** A small drawn icon before the label. */
  icon?: IconName;
  /** An emoji in the icon's place, such as a status's. */
  emoji?: string;
  /** What a screen reader says, where the label alone would not explain it. */
  ariaLabel?: string;
  /**
   * Starts a group: a hairline above it, and its name when given. Items that
   * belong together read as one, so a long menu scans in sections.
   */
  section?: string | true;
  /** Danger-zone actions read red. */
  destructive?: boolean;
  /** Ticked when chosen: the one of a set, or each of several in a `multiple` menu. */
  checked?: boolean;
  /** A word or two after the label, such as how long a status lasts. */
  hint?: string;
  /** A quieter line under the label, such as what the item acts on. */
  description?: string;
  /** The keys that do the same, as keycaps after the label; a phone's sheet leaves them out. */
  keys?: string[];
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuProps {
  /** Accessible name, e.g. "Actions for Sam Rivera". */
  label: string;
  items: MenuItem[];
  /** Small trigger for tight rows; default fits a full-width row. */
  triggerClassName?: string;
  triggerContent?: React.ReactNode;
  /**
   * The trigger's own accessible name, for one whose content says only part of
   * it. Said in one piece: a visually hidden span beside the content reads with
   * a stray space before its comma, as "My Workspace , workspace menu".
   */
  triggerLabel?: string;
  disabled?: boolean;
  /** A hint on the trigger, for one that shows only an icon. It stays away while the menu is open. */
  tooltip?: string;
  /** Line the menu up with the trigger's start rather than its end. */
  align?: "start" | "end";
  /** Told when the menu opens and closes, for a trigger that hides on its own. */
  onOpenChange?: (open: boolean) => void;
  /** Opens and closes it from outside too, as a long press does. */
  open?: boolean;
  /** Shown above the items, such as a row of quick reactions. */
  header?: (close: () => void) => React.ReactNode;
  /**
   * Who or what the menu is for, atop its items in a dropdown and a sheet
   * alike. Only to look at: the trigger's name already says it.
   */
  heading?: React.ReactNode;
  /** On a phone, rise from the bottom of the screen within a thumb's reach. */
  sheet?: boolean;
  /** How wide it opens, for items such as device names that need the room. */
  width?: number;
  /** Any number of its items can be ticked, each on its own, as filters are. */
  multiple?: boolean;
}

/**
 * One menu for every row of actions, so a person reads as a name rather than
 * five buttons. Built on the modal layer: Escape and a press outside close
 * only the menu, the page underneath stays inert, and focus returns to the
 * trigger. Arrow keys move, Enter chooses, Tab closes and returns focus.
 * Scrolling moves the menu with its trigger instead of dismissing it, so a
 * live timeline settling under an open menu does not take the menu with it.
 */
export function Menu({
  label,
  items,
  triggerClassName,
  triggerContent,
  triggerLabel,
  disabled,
  tooltip,
  align = "end",
  onOpenChange,
  open: openProp,
  header,
  heading,
  sheet = false,
  width,
  multiple = false,
}: MenuProps) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOpenState(next);
    onOpenChange?.(next);
  };
  const trigger = useRef<HTMLButtonElement>(null);
  const [, panelArrived] = useState(0);
  const giveUp = useEffectEvent(() => setOpen(false));

  // Opened before its items have arrived: draw them once they have. If they
  // cannot come, it closes again, so the next press asks for them afresh.
  useEffect(() => {
    if (!open || menuPanel.loaded()) return;
    let alive = true;
    loadMenuPanel().then(
      () => alive && panelArrived((version) => version + 1),
      () => alive && giveUp(),
    );
    return () => {
      alive = false;
    };
  }, [open]);

  const button = (
    <button
      ref={trigger}
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={triggerLabel ?? (typeof triggerContent === "undefined" ? label : undefined)}
      disabled={disabled}
      onClick={() => setOpen(true)}
      // Down or Up on a menu's button opens it, as on a native menu button.
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        setOpen(true);
      }}
      className={
        triggerClassName ??
        "icon-live rounded-lg border border-edge px-2 py-1 text-[12px] text-ink-dim transition-colors hover:bg-ink/[0.05] hover:text-ink disabled:opacity-40"
      }
    >
      {triggerContent ?? <Icon name="dots" size={15} strokeWidth={2} />}
    </button>
  );

  const MenuPanel = menuPanel.loaded();
  return (
    <>
      {/* Always the same button, open or not: one put in its place as the menu
          opens is not the one focus can go back to when it closes. */}
      {tooltip ? (
        <Tooltip label={tooltip} disabled={open}>
          {button}
        </Tooltip>
      ) : (
        button
      )}
      {open && MenuPanel && (
        <MenuPanel
          label={label}
          items={items}
          header={header}
          heading={heading}
          sheet={sheet}
          width={width}
          align={align}
          multiple={multiple}
          anchor={() => trigger.current?.getBoundingClientRect() ?? null}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
