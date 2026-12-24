import { memo, useEffect, useRef, useState } from "react";
import type { ID } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import { namesList } from "../lib/catchUp.js";
import { keepInSight } from "../lib/keepInSight.js";
import { TOUCH_QUERY } from "../lib/layout.js";
import { useLongPress } from "../lib/useLongPress.js";
import { useMediaQuery } from "../lib/useMediaQuery.js";
import { AvatarWithPresence, PresenceDot } from "./Avatar.js";
import { Badge } from "./Badge.js";
import { Icon, type IconName } from "./Icon.js";
import { Menu, type MenuItem } from "./Menu.js";
import { useChanges } from "./Motion.js";
import { Tooltip } from "./Tooltip.js";

/** One of the small buttons at the end of a channel's row: add people, invite, settings. */
export type RowActionKind = "add" | "invite" | "settings";

interface RowAction {
  kind: RowActionKind;
  label: string;
  /** What the row's More menu calls it, where the row's name goes without saying. */
  menuLabel?: string;
  icon: IconName;
}

function rowAction(kind: RowActionKind, name: string): RowAction {
  if (kind === "add")
    return { kind, label: `Add people to ${name}`, menuLabel: "Add people", icon: "userPlus" };
  if (kind === "invite") return { kind, label: "Invite people", icon: "userPlus" };
  return {
    kind,
    label: `Channel settings for ${name}`,
    menuLabel: "Channel settings",
    icon: "settings",
  };
}

/** What every row calls back, by its conversation's id: the same object for every row and drawing. */
export interface RowCalls {
  open: (id: ID) => void;
  action: (id: ID, kind: RowActionKind) => void;
  /** The row's own More menu, made as it opens. */
  menu: (id: ID, label: string) => MenuItem[];
  dragStart: (id: ID, event: React.DragEvent) => void;
  dragEnd: () => void;
}

const ROW_ACTION =
  "flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.08] hover:text-ink";

/**
 * A conversation's row. Its props are plain values and one shared `calls`, so
 * a row is drawn again only when what it shows changes (O21).
 */
export const ChannelRow = memo(function ChannelRow(props: {
  id: ID;
  active: boolean;
  unread: boolean;
  muted: boolean;
  draft: boolean;
  /** Who is in this channel’s huddle, by name, a line each; empty for none. */
  huddle: string;
  /** Unread messages here that name this user; 0 for none. */
  mentions: number;
  /** What it is, for the mark before its name. */
  mark: "public" | "private" | "announcement" | "shared" | "direct";
  /** Whom a direct conversation is with, by id and space apart; the workspace a shared channel is shared with. */
  with: string;
  label: string;
  /**
   * Shown at the row's end while it is pointed at, holds the keyboard, or is
   * the one open, as Discord shows its invite and settings (theme.css). Their
   * kinds, space apart.
   */
  actions: string;
  calls: RowCalls;
}) {
  const { id, calls } = props;
  const roomy = props.mark === "direct";
  const huddle = props.huddle ? props.huddle.split("\n") : [];
  const showUnread = props.unread && !props.active && !props.muted;
  // One that comes while the sidebar is open pops in, as the counts do.
  const unreadCame = useChanges(showUnread);
  const [menuOpen, setMenuOpen] = useState(false);
  const actions = props.actions
    ? props.actions.split(" ").map((kind) => rowAction(kind as RowActionKind, props.label))
    : [];
  const count = actions.length + 1;
  // The row's buttons are in its More menu too, so Tab passes the row and its
  // More alone, not every button on every row; a pointer still has them. The
  // items are made only while the menu is open.
  const items: MenuItem[] = menuOpen
    ? [
        ...actions.map((action): MenuItem => ({
          id: `action:${action.label}`,
          label: action.menuLabel ?? action.label,
          icon: action.icon,
          onSelect: () => calls.action(id, action.kind),
        })),
        ...calls
          .menu(id, props.label)
          .map((item, i) =>
            i === 0 && actions.length > 0 && !item.section
              ? { ...item, section: true as const }
              : item,
          ),
      ]
    : [];
  // Holding the row opens its menu, on iOS too, where there is no right-click.
  const hold = useLongPress(() => setMenuOpen(true));
  // A finger's hold is for the menu; iOS would start a drag with it instead.
  const touch = useMediaQuery(TOUCH_QUERY);
  // The open conversation stays in sight, however it was opened: Alt+Down
  // through a long list went past the bottom of the sidebar and on unseen.
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (props.active && row.current) keepInSight(row.current, ".sidebar-scroll");
  }, [props.active]);
  return (
    <li
      ref={row}
      className="channel-item relative"
      data-conversation={id}
      data-active={props.active || undefined}
      // Alt+Shift+Up/Down go to the next of these (conversationKeys.ts).
      data-unread={(props.unread && !props.muted) || props.mentions > 0 || undefined}
      data-actions={count}
      data-menu-open={menuOpen || undefined}
    >
      {/* Discord's unread nub, at the very edge of the sidebar. */}
      {showUnread && (
        <span
          aria-hidden="true"
          className={`fc-fill absolute -left-2 top-1/2 h-2 w-1 -translate-y-1/2 rounded-r-full bg-ink ${
            unreadCame ? "animate-badge-in" : ""
          }`}
        />
      )}
      <button
        onClick={() => calls.open(id)}
        {...hold}
        draggable={touch ? undefined : true}
        onDragStart={touch ? undefined : (event) => calls.dragStart(id, event)}
        onDragEnd={touch ? undefined : calls.dragEnd}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuOpen(true);
        }}
        aria-current={props.active ? "page" : undefined}
        className={`channel-row flex h-[34px] w-full items-center gap-2 rounded-lg px-2 text-left text-[15px] font-medium transition-colors ${
          props.active
            ? "channel-row-active text-ink"
            : props.muted
              ? "text-ink-faint hover:bg-ink/[0.06]"
              : props.unread
                ? "font-semibold text-ink hover:bg-ink/[0.06]"
                : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink-dim"
        }`}
      >
        <span
          className={`flex shrink-0 items-center justify-center ${
            roomy ? "w-5" : "w-4"
          } ${props.active ? "text-copper" : showUnread ? "text-ink-dim" : "text-ink-faint"}`}
        >
          {roomy ? <DmMark with={props.with} /> : <RoomMark mark={props.mark} with={props.with} />}
        </span>{" "}
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        {huddle.length > 0 && (
          <span
            role="img"
            aria-label={`Huddle with ${namesList(huddle)}`}
            title={`Huddle with ${namesList(huddle)}`}
            className="flex shrink-0 items-center gap-0.5 text-online"
          >
            <Icon name="headphones" size={14} />
            <span className="tabular text-[11px] font-semibold">{huddle.length}</span>
          </span>
        )}
        {props.draft && !props.active && (
          <span role="img" aria-label="Draft" title="Draft" className="shrink-0 text-ink-faint">
            <Icon name="edit" size={13} />
          </span>
        )}
        {props.muted && (
          <span role="img" aria-label="Muted" title="Muted" className="shrink-0 text-ink-faint">
            <Icon name="bellOff" size={13} />
          </span>
        )}
        <Badge
          count={props.mentions}
          label={`${props.mentions} unread ${
            props.mentions === 1 ? "mention" : "mentions"
          } in ${props.label}`}
        />
      </button>
      {/* Beside the row's button, not in it: a button may not hold another. */}
      <span className="channel-actions absolute right-1 top-1/2 -translate-y-1/2 items-center gap-0.5">
        {actions.map((action) => (
          <Tooltip key={action.kind} label={action.label}>
            <button
              type="button"
              aria-label={action.label}
              onClick={() => calls.action(id, action.kind)}
              tabIndex={-1}
              className={ROW_ACTION}
            >
              <Icon name={action.icon} size={15} />
            </button>
          </Tooltip>
        ))}
        <Menu
          label={`Options for ${props.label}`}
          items={items}
          sheet
          open={menuOpen}
          onOpenChange={setMenuOpen}
          tooltip="More"
          triggerLabel={`More options for ${props.label}`}
          triggerContent={<Icon name="dots" size={15} strokeWidth={2} />}
          triggerClassName={`icon-live ${ROW_ACTION}`}
        />
      </span>
    </li>
  );
});

/** A channel's mark before its name: #, a lock, a megaphone, or a link for one shared. */
function RoomMark(props: { mark: string; with: string }) {
  if (props.mark === "shared")
    return (
      <span role="img" aria-label={`Shared with ${props.with}`} title={`Shared with ${props.with}`}>
        <Icon name="link" size={14} />
      </span>
    );
  if (props.mark === "announcement")
    return (
      <span role="img" aria-label="Announcement channel" title="Announcement channel">
        <Icon name="megaphone" size={14} />
      </span>
    );
  if (props.mark === "private")
    return (
      <span role="img" aria-label="Private channel" title="Private channel">
        <Icon name="lock" size={14} />
      </span>
    );
  // Drawn, and still read as "# general" as it was typed.
  return (
    <>
      <Icon name="hash" size={15} />
      <span className="sr-only">#</span>
    </>
  );
}

/**
 * The face of whom a direct conversation is with, and whether anyone in it is
 * here. It alone reads presence, so someone coming and going redraws their
 * conversations' marks, not the sidebar.
 */
function DmMark(props: { with: string }) {
  const others = props.with ? props.with.split(" ") : [];
  const first = useWorkspace((s) => s.users[others[0] ?? ""]);
  const here = useWorkspace((s) =>
    others.some((id) => s.presence[id] === "online")
      ? "online"
      : others.some((id) => s.presence[id] === "away")
        ? "away"
        : "",
  );
  const online = here === "online";
  const away = here === "away";
  return first ? (
    <AvatarWithPresence
      user={first}
      online={online}
      away={away}
      size={20}
      ring="var(--color-deep)"
    />
  ) : (
    <PresenceDot online={online} away={away} />
  );
}
