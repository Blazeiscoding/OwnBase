import type { ReactNode, RefObject } from "react";
import { Icon } from "./Icon.js";

/** Literal, so Tailwind finds them. */
const WIDTHS = {
  240: "flex w-[240px] max-w-full shrink-0 flex-col border-l border-edge",
  380: "flex w-[380px] max-w-full shrink-0 flex-col border-l border-edge",
  420: "flex w-[420px] max-w-full shrink-0 flex-col border-l border-edge",
} as const;

/**
 * What every side panel beside the conversation is drawn in: a column with a
 * heading, the panel's own controls and Close along its top. The panel calls
 * usePanelFocus itself and hands over its refs. One that has no `heading`
 * ref, such as a thread, whose reply box takes focus, leaves its heading out
 * of focus.
 */
export function PanelShell(props: {
  /** The landmark's name. */
  label: string;
  width?: keyof typeof WIDTHS;
  focus: {
    panel: RefObject<HTMLElement | null>;
    heading?: RefObject<HTMLHeadingElement | null>;
  };
  title: ReactNode;
  /**
   * Where it is, faint after the title, as a thread or a summary names its
   * conversation. Given at all, even as null, the title makes room for it.
   */
  place?: ReactNode;
  /** The panel's own buttons, before Close. */
  actions?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  /** Close takes a finger's width beyond its edges, as a thread's does on a phone. */
  touchClose?: boolean;
  children: ReactNode;
}) {
  const { heading } = props.focus;
  const placed = props.place !== undefined;
  return (
    <aside ref={props.focus.panel} aria-label={props.label} className={WIDTHS[props.width ?? 380]}>
      <header className="flex h-12 shrink-0 items-center gap-1 pl-4 pr-2 shadow-[0_1px_0_var(--color-edge)]">
        <h2
          ref={heading}
          tabIndex={heading ? -1 : undefined}
          className={`${placed ? "flex min-w-0 flex-1 items-baseline gap-2" : "flex-1"} text-[15px] font-semibold${heading ? " outline-none" : ""}`}
        >
          {props.title}
          {placed && props.place && (
            <span className="truncate text-[13px] font-normal text-ink-faint">{props.place}</span>
          )}
        </h2>
        {props.actions}
        <button
          type="button"
          onClick={props.onClose}
          aria-label={props.closeLabel}
          className={`${props.touchClose ? "touch-target " : ""}flex size-8 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink`}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      {props.children}
    </aside>
  );
}
