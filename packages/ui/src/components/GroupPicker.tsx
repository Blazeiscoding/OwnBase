import { useMemo } from "react";
import type { ID } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import { GroupDot } from "./GroupDot.js";

/**
 * Chooses user groups (K33) for a permission or for who posts in a channel:
 * a box for each group, by handle and colour. A group chosen that has since
 * been deleted is gone from the list, as the server forgets it too.
 */
export function GroupPicker({
  label,
  chosen,
  onChange,
  disabled,
}: {
  label: string;
  chosen: readonly ID[];
  onChange: (ids: ID[]) => void;
  disabled?: boolean;
}) {
  const groups = useWorkspace((s) => s.userGroups);
  const sorted = useMemo(
    () => Object.values(groups).sort((a, b) => a.handle.localeCompare(b.handle)),
    [groups],
  );
  if (sorted.length === 0)
    return (
      <p className="text-[13px] text-ink-faint">
        There are no groups yet. An admin can make one in Groups, in the workspace menu.
      </p>
    );
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {sorted.map((group) => {
        const on = chosen.includes(group.id);
        return (
          <label
            key={group.id}
            title={group.name}
            className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[13px] transition-colors ${
              on
                ? "border-ink/30 bg-ink/[0.04] text-ink"
                : "border-edge text-ink-dim hover:border-ink/20"
            }`}
          >
            <input
              type="checkbox"
              checked={on}
              disabled={disabled}
              onChange={() =>
                onChange(on ? chosen.filter((id) => id !== group.id) : [...chosen, group.id])
              }
              className="accent-[var(--color-copper)]"
            />
            <GroupDot color={group.color} />@{group.handle}
          </label>
        );
      })}
    </div>
  );
}
