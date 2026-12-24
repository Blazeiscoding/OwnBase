import { useRef, useState } from "react";
import type { FileType, ID } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import {
  DATE_PRESETS,
  FILE_TYPE_LABELS,
  filterLabel,
  kindOf,
  localDay,
  withFilter,
} from "../lib/searchFilters.js";
import { isImeKey } from "../lib/textInput.js";
import { Icon } from "./Icon.js";
import { Menu, type MenuItem } from "./Menu.js";
import { Popover } from "./Popover.js";
import { inputCls } from "./TextField.js";
import { useConversationName } from "./useConversationName.js";

/** A filter that is not chosen yet, as a small pill that opens its choices. */
const ADD_FILTER =
  "inline-flex h-7 items-center gap-1 rounded-full border border-edge px-2.5 text-[12px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.05] hover:text-ink aria-expanded:bg-ink/[0.05] aria-expanded:text-ink";

/** A filter in force, with the one click that takes it away. */
function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex h-7 max-w-full items-center gap-0.5 rounded-full border border-copper/40 bg-copper/[0.1] pl-2.5 pr-0.5 text-[12px] font-medium text-ink">
      <span className="truncate">{label}</span>
      <button
        type="button"
        aria-label={`Remove filter: ${label}`}
        onClick={onRemove}
        className="grid size-6 shrink-0 place-items-center rounded-full text-ink-dim transition-colors hover:bg-ink/[0.08] hover:text-ink"
      >
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}

/** The Date choices: a few spans of time, or a day on either side. */
function DateFilter(props: {
  after: string | null;
  before: string | null;
  onChange: (kind: "after" | "before", day: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className={ADD_FILTER}
      >
        Date
        <Icon name="chevronDown" size={12} />
      </button>
      {open && (
        <Popover
          label="Date"
          anchor={trigger}
          align="start"
          side="below"
          width={320}
          onClose={() => setOpen(false)}
        >
          <div className="flex flex-col p-1">
            {DATE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  props.onChange("after", localDay(preset.offset));
                  props.onChange("before", null);
                  setOpen(false);
                }}
                className="rounded-lg px-2.5 py-1.5 text-left text-sm text-ink-dim transition-colors hover:bg-copper/[0.12] hover:text-ink"
              >
                {preset.label}
              </button>
            ))}
            <div role="separator" className="mx-1.5 my-1 h-px bg-edge" />
            {/* A day counts as it is typed, so Enter only puts the choices away. */}
            <div
              role="presentation"
              className="grid grid-cols-2 gap-2 px-1.5 pb-1.5 pt-1"
              onKeyDown={(e) => {
                if (e.key !== "Enter" || isImeKey(e.nativeEvent)) return;
                e.preventDefault();
                setOpen(false);
              }}
            >
              <label className="min-w-0 text-xs text-ink-faint">
                After
                <input
                  type="date"
                  className={inputCls}
                  value={props.after ?? ""}
                  onChange={(e) => props.onChange("after", e.target.value || null)}
                />
              </label>
              <label className="min-w-0 text-xs text-ink-faint">
                Before
                <input
                  type="date"
                  className={inputCls}
                  value={props.before ?? ""}
                  onChange={(e) => props.onChange("before", e.target.value || null)}
                />
              </label>
            </div>
          </div>
        </Popover>
      )}
    </>
  );
}

/** The filters in force as chips, then the menus that add more. */
export function SearchFilters({
  filters,
  setFilters,
  scope,
  setScope,
  channelId,
  onRemoved,
}: {
  filters: string[];
  setFilters: (next: (before: string[]) => string[]) => void;
  /** The one conversation searched, or "" for all of them. */
  scope: string;
  setScope: (scope: string) => void;
  /** The conversation search was opened over, which In offers first. */
  channelId: ID | null | undefined;
  /** A chip that is taken away takes focus with it. */
  onRemoved: () => void;
}) {
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const conversationName = useConversationName();

  function removeFilter(token: string) {
    setFilters((before) => before.filter((filter) => filter !== token));
    onRemoved();
  }
  function toggleFilter(token: string) {
    if (filters.includes(token)) removeFilter(token);
    else setFilters((before) => withFilter(before, token));
  }
  function setDay(kind: "after" | "before", day: string | null) {
    setFilters((before) => {
      const others = before.filter((filter) => kindOf(filter) !== kind);
      return day ? withFilter(others, `${kind}:${day}`) : others;
    });
  }

  const after = filters.find((filter) => kindOf(filter) === "after")?.slice(6) ?? null;
  const before = filters.find((filter) => kindOf(filter) === "before")?.slice(7) ?? null;

  const people: MenuItem[] = Object.values(users)
    .filter((user) => !user.deactivated || filters.includes(`from:${user.handle.toLowerCase()}`))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((user) => {
      const token = `from:${user.handle.toLowerCase()}`;
      return {
        id: user.id,
        label: user.displayName,
        hint: `@${user.handle}`,
        checked: filters.includes(token),
        onSelect: () => toggleFilter(token),
      };
    });
  const here = channelId && channels[channelId] ? channelId : null;
  const places: MenuItem[] = [
    ...(here ? [here] : []),
    ...Object.values(channels)
      .filter((channel) => channel.id !== here)
      .sort((a, b) => conversationName(a.id).localeCompare(conversationName(b.id)))
      .map((channel) => channel.id),
  ].map((id, index) => ({
    id,
    label: conversationName(id),
    hint: id === here ? "This conversation" : undefined,
    section: here && index === 1 ? true : undefined,
    checked: scope === id,
    onSelect: () => setScope(scope === id ? "" : id),
  }));
  const kinds: MenuItem[] = (
    [
      ["has:file", "A file"],
      ["has:link", "A link"],
      ...(Object.entries(FILE_TYPE_LABELS) as [FileType, string][]).map(
        ([type, label]): [string, string] => [`type:${type}`, label],
      ),
    ] satisfies [string, string][]
  ).map(([token, label], index) => ({
    id: token,
    label,
    section: index === 2 ? "Kind of file" : undefined,
    checked: filters.includes(token),
    onSelect: () => toggleFilter(token),
  }));
  const chipCount = filters.length + (scope ? 1 : 0);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {scope && (
        <FilterChip
          label={`In ${conversationName(scope)}`}
          onRemove={() => {
            setScope("");
            onRemoved();
          }}
        />
      )}
      {filters.map((filter) => (
        <FilterChip
          key={filter}
          label={filterLabel(filter, users)}
          onRemove={() => removeFilter(filter)}
        />
      ))}
      <Menu
        label="From"
        items={people}
        align="start"
        multiple
        width={260}
        triggerClassName={ADD_FILTER}
        triggerContent={
          <>
            From
            <Icon name="chevronDown" size={12} />
          </>
        }
      />
      <Menu
        label="In"
        items={places}
        align="start"
        width={260}
        triggerClassName={ADD_FILTER}
        triggerContent={
          <>
            In
            <Icon name="chevronDown" size={12} />
          </>
        }
      />
      <Menu
        label="Has"
        items={kinds}
        align="start"
        multiple
        width={220}
        triggerClassName={ADD_FILTER}
        triggerContent={
          <>
            Has
            <Icon name="chevronDown" size={12} />
          </>
        }
      />
      <DateFilter after={after} before={before} onChange={setDay} />
      {chipCount > 1 && (
        <button
          type="button"
          onClick={() => {
            setFilters(() => []);
            setScope("");
            onRemoved();
          }}
          className="h-7 px-1.5 text-[12px] font-medium text-ink-faint transition-colors hover:text-ink"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
