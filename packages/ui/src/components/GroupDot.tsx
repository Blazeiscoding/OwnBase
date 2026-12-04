import type { GroupColor } from "@ownbase/protocol";

/** Written out whole, so the stylesheet keeps each fill. */
const FILLS: Record<GroupColor, string> = {
  red: "bg-group-red",
  orange: "bg-group-orange",
  yellow: "bg-group-yellow",
  green: "bg-group-green",
  teal: "bg-group-teal",
  blue: "bg-group-blue",
  purple: "bg-group-purple",
  pink: "bg-group-pink",
};

/**
 * A user group's colour (K33): a dot beside its handle or name, never the only
 * sign of which group it is. Nothing for a group with no colour.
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
      className={`group-dot inline-block shrink-0 rounded-full ${FILLS[color]} ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
