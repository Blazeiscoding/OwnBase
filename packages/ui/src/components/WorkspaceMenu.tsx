import { WORKSPACE_MENU, menuItems, type ActionContext } from "../lib/actions.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import type { OtherWorkspace } from "./WorkspaceRail.js";

/**
 * The workspace's name, at the top of the sidebar, opens what concerns the
 * workspace: bringing people in, running it, and moving to another one.
 * Two sign-ins to workspaces with the same name are told apart by the
 * account and the address.
 */
export function WorkspaceMenu(props: {
  name: string;
  others: OtherWorkspace[];
  onOpen?: (url: string) => void;
  onAdd: () => void;
  actions: ActionContext;
}) {
  const items = menuItems(WORKSPACE_MENU, props.actions);
  // Reports waiting for an admin, which the menu's trigger shows as a dot.
  const waiting = items.some((item) => item.id === "reports")
    ? (props.actions.state.openReports ?? 0)
    : 0;
  const names = props.others.map((w) => w.name);
  props.others.forEach((w, i) => {
    const shared = names.filter((n) => n === w.name).length > 1 || w.name === props.name;
    items.push({
      id: w.url,
      label: `${w.name} · @${w.handle}${shared ? ` · ${w.url.replace(/^https?:\/\//, "")}` : ""}`,
      section: i === 0 ? "Switch to" : undefined,
      onSelect: () => props.onOpen?.(w.url),
    });
  });
  items.push({
    id: "add",
    label: "Add or join a workspace…",
    icon: "plus",
    section: props.others.length === 0 ? true : undefined,
    onSelect: props.onAdd,
  });
  return (
    <Menu
      label="Workspace"
      triggerLabel={`${props.name}, workspace menu${
        waiting ? `, ${waiting} reported ${waiting === 1 ? "message" : "messages"} waiting` : ""
      }`}
      items={items}
      align="start"
      // Wider than the sidebar's 224: "Reported messages" and its "1 waiting" were
      // cut to "Reported me…".
      width={256}
      triggerClassName="group/ws flex h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-ink/[0.06]"
      triggerContent={
        <>
          <span className="min-w-0 flex-1 truncate">{props.name}</span>
          {waiting > 0 && (
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-alert" />
          )}
          <Icon
            name="chevronDown"
            size={16}
            className="shrink-0 text-ink-faint transition-colors group-hover/ws:text-ink"
          />
        </>
      }
    />
  );
}
