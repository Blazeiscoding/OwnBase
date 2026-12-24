import { Badge } from "./Badge.js";
import { Icon, type IconName } from "./Icon.js";
import { Menu, type MenuItem } from "./Menu.js";
import { Tooltip } from "./Tooltip.js";

/** The menu on a section's header, named for the section. */
export interface SectionMenu {
  label: string;
  items: MenuItem[];
}

export function SectionHeader(props: {
  label: string;
  /** Which section this heads, for focus to find its toggle by. */
  section: string;
  /** Folded away, as Discord's categories fold; a click opens it again. */
  collapsed?: boolean;
  onToggle?: () => void;
  /** Each action shows only its icon, and its label names it. */
  actions: { label: string; icon: IconName; onClick: () => void; badge?: number }[];
  /** A section of this account's own has a menu of what can be done to it (E8). */
  menu?: SectionMenu;
}) {
  return (
    <div className="group/section mb-0.5 flex h-7 items-center justify-between pr-0.5">
      <button
        type="button"
        onClick={props.onToggle}
        data-section-toggle={props.section}
        aria-expanded={props.onToggle ? !props.collapsed : undefined}
        className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md py-1 pl-0.5 text-left text-[13px] font-medium text-ink-faint transition-colors hover:text-ink-dim"
      >
        <Icon
          name="chevronDown"
          size={12}
          className={`shrink-0 transition-transform duration-150 ${props.collapsed ? "-rotate-90" : ""}`}
        />
        <span className="truncate">{props.label}</span>
      </button>
      <span className="flex items-center gap-0.5">
        {props.actions.map((a) => (
          <Tooltip key={a.label} label={a.label}>
            <button
              onClick={a.onClick}
              aria-label={a.badge ? `${a.label}, ${a.badge} new` : a.label}
              className="relative flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
            >
              <Icon name={a.icon} size={15} />
              <Badge
                count={a.badge ?? 0}
                dot
                className="absolute -right-0.5 -top-0.5 ring-2 ring-deep"
              />
            </button>
          </Tooltip>
        ))}
        {props.menu && (
          <Menu
            label={`Options for ${props.menu.label}`}
            items={props.menu.items}
            sheet
            tooltip="Section options"
            triggerLabel={`Options for section ${props.menu.label}`}
            triggerContent={<Icon name="dots" size={15} strokeWidth={2} />}
            triggerClassName="icon-live flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
          />
        )}
      </span>
    </div>
  );
}
