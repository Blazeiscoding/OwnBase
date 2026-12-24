import type { UnreadSummary } from "@ownbase/protocol";
import { useCurrentWorkspaceIcon } from "../lib/workspaceIcon.js";
import { Icon } from "./Icon.js";
import { CountBadge } from "./Motion.js";
import { Tooltip } from "./Tooltip.js";
import { WorkspaceIcon } from "./WorkspaceIcon.js";

/** A saved sign-in to another workspace, without its credentials. */
export interface OtherWorkspace {
  url: string;
  name: string;
  handle: string;
  /** Its icon as this device keeps it, when it has one. */
  icon?: string | null;
  /** What waits there, when it said (`useOtherWorkspacesUnread`). */
  waiting?: UnreadSummary;
}

/**
 * Discord's rail of servers, for OwnBase's workspaces: this one, marked as on
 * screen, then this device's other saved sign-ins, then a way to add one.
 * The same choices as the menu on the workspace's name, one click away.
 */
export function WorkspaceRail(props: {
  name: string;
  unread: number;
  others: OtherWorkspace[];
  /** Where this workspace sits among the others. */
  place: number;
  onOpen?: (url: string) => void;
  onAdd: () => void;
}) {
  const icon = useCurrentWorkspaceIcon();
  const place = Math.min(props.place, props.others.length);
  const other = (w: OtherWorkspace) => (
    <RailItem
      key={w.url}
      label={`${w.name} · @${w.handle}${waitingWords(w.waiting)}`}
      title={w.name}
      icon={w.icon}
      badge={w.waiting?.mentions}
      unread={!!w.waiting?.unread}
      onClick={() => props.onOpen?.(w.url)}
    />
  );
  return (
    <div
      role="group"
      aria-label="Workspaces"
      className="workspace-rail titlebar-drag flex w-[72px] shrink-0 flex-col items-center gap-2 overflow-y-auto pb-3 pt-3"
    >
      {props.others.slice(0, place).map(other)}
      <RailItem label={props.name} current badge={props.unread} icon={icon} />
      {props.others.slice(place).map(other)}
      <span aria-hidden="true" className="h-0.5 w-8 shrink-0 rounded-full bg-edge" />
      <div className="group relative flex w-full justify-center">
        <Tooltip label="Add or join a workspace" side="right">
          <button
            onClick={props.onAdd}
            aria-label="Add or join a workspace"
            className="squircle flex size-12 items-center justify-center bg-raised text-ink-dim hover:bg-lifted hover:text-ink"
          >
            <Icon name="plus" size={22} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** What waits in another workspace, said after its name to a screen reader. */
function waitingWords(waiting: UnreadSummary | undefined): string {
  if (!waiting) return "";
  if (waiting.mentions > 0)
    return `, ${waiting.mentions} ${waiting.mentions === 1 ? "mention" : "mentions"}`;
  return waiting.unread ? ", unread messages" : "";
}

function RailItem(props: {
  /** What it is called to a screen reader. */
  label: string;
  /** What its initials and tooltip are made from; the label when absent. */
  title?: string;
  /** The workspace's icon, when it has one to show; its coloured square when not. */
  icon?: string | null;
  current?: boolean;
  badge?: number;
  /** Something unread waits there: Discord's nub beside it. */
  unread?: boolean;
  onClick?: () => void;
}) {
  const title = props.title ?? props.label;
  return (
    <div className="group relative flex w-full justify-center">
      {/* Discord's pill: a bar for the workspace on screen, a nub when pointed at. */}
      <span
        aria-hidden="true"
        className="rail-pill"
        data-state={props.current ? "current" : props.unread ? "unread" : undefined}
      />
      <Tooltip label={title} side="right">
        <button
          onClick={props.onClick}
          aria-label={props.label}
          aria-current={props.current ? "page" : undefined}
          className="squircle relative flex size-12 shrink-0 select-none items-center justify-center text-[15px] font-semibold text-white"
        >
          <WorkspaceIcon
            name={title}
            src={props.icon}
            size={48}
            letters={2}
            className="rounded-[inherit]"
          />
          <CountBadge
            count={props.badge ?? 0}
            aria-hidden="true"
            className="badge-mention absolute -bottom-1 -right-1 min-w-5 rounded-full px-1 text-center text-[11px] font-semibold leading-4 ring-4 ring-deep"
          />
        </button>
      </Tooltip>
    </div>
  );
}
