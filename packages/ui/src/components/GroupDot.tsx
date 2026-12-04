import type { GroupColor } from "@ownbase/protocol";

/**
 * A user group's colour (K33): a dot beside its handle or name, never the only
 * sign of which group it is. Nothing for a group with no colour. theme.css
 * fills it by `data-group-color`, which keeps the first-load script small.
 */
export function GroupDot({
  color,
  size = 8,
  className = "",
}: {
  color: GroupColor | undefined;
  size?: number;
  className?: string;
}) {
  if (!color) return null;
  return (
    <span
      aria-hidden="true"
      data-group-color={color}
      className={`group-dot inline-block shrink-0 rounded-full ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
