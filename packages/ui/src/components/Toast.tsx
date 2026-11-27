import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { preloadable } from "../lib/preloadable.js";

type Item = (typeof import("./ToastItem.js"))["ToastItem"];
/**
 * Each notice is drawn by ToastItem, out of the first download. It is fetched
 * as the app starts and drawn directly from then on; a notice that comes
 * first waits for it in its region.
 */
const toastItem = preloadable<Item>(() =>
  import("./ToastItem.js").then((module) => module.ToastItem),
);
export const loadToastItem = toastItem.load;

export interface ToastAction {
  /** Names the action, so the button never reads "OK". */
  label: string;
  run: () => void | Promise<void>;
}

export interface ToastRequest {
  /** What happened, in one line and in the words the person would use. */
  message: string;
  /** A success or a heads-up clears itself; a failure waits to be read. */
  kind?: "success" | "info" | "error";
  /** Offered only where the operation supports it: try again, or undo. */
  action?: ToastAction;
}

/** Shows a notice. Returns a function that takes it back off the screen. */
type Show = (request: ToastRequest) => () => void;

export const ToastContext = createContext<Show | null>(null);

/**
 * Report something that finished away from the control that started it: a
 * reaction the server refused, a pin that came back undone. Notices never take
 * focus and never make the page inert, so whatever someone was typing survives
 * one appearing.
 */
export function useToast(): Show {
  const show = useContext(ToastContext);
  if (!show) throw new Error("ToastContext missing");
  return show;
}

/**
 * Notices about one control's tries, such as joining a huddle: each new try
 * takes the last one's notice back first, so a failure ("access is blocked")
 * does not stay up beside a try that has since worked.
 */
export function useTryNotice(): { show: (request: ToastRequest) => void; clear: () => void } {
  const toast = useToast();
  const last = useRef<(() => void) | null>(null);
  return useMemo(() => {
    const clear = () => {
      last.current?.();
      last.current = null;
    };
    return {
      clear,
      show: (request) => {
        clear();
        last.current = toast(request);
      },
    };
  }, [toast]);
}

/** Beyond this the oldest notice is older news than the screen has room for. */
const MAX_VISIBLE = 4;

export interface Shown {
  id: number;
  message: string;
  kind: "success" | "info" | "error";
  action?: ToastAction;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown[]>([]);
  const serial = useRef(0);

  const dismiss = useCallback((id: number) => {
    setShown((list) => list.filter((notice) => notice.id !== id));
  }, []);

  const show = useCallback<Show>((request) => {
    const notice: Shown = {
      id: ++serial.current,
      message: request.message,
      kind: request.kind ?? "error",
      action: request.action,
    };
    setShown((list) => {
      // The same news twice over is one notice. The newer copy replaces the
      // older, so a screen reader hears it again and a success's countdown
      // starts again, rather than stacking identical lines.
      const rest = list.filter(
        (earlier) => earlier.message !== notice.message || earlier.kind !== notice.kind,
      );
      return [...rest, notice].slice(-MAX_VISIBLE);
    });
    return () => setShown((list) => list.filter((entry) => entry.id !== notice.id));
  }, []);

  // Before any workspace has opened, a sign-in can already have news to report.
  useEffect(() => void loadToastItem().catch(() => undefined), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      {createPortal(<ToastStack shown={shown} dismiss={dismiss} />, document.body)}
    </ToastContext.Provider>
  );
}

/** A pointer over a notice, or focus inside one, holds every countdown. */
export type Hold = `${"pointer" | "focus"}:${number}`;

function ToastStack({ shown, dismiss }: { shown: Shown[]; dismiss: (id: number) => void }) {
  const stack = useRef<HTMLDivElement>(null);
  // Kept per notice rather than as one flag, so a notice removed while held
  // takes its hold with it. Browsers fire neither blur nor pointerleave for
  // an element that leaves the document, and one stuck flag would stop every
  // countdown for good.
  const [holds, setHolds] = useState<ReadonlySet<Hold>>(() => new Set());
  /** Where keyboard focus was before it entered the stack. */
  const cameFrom = useRef<HTMLElement | null>(null);
  /** The position a focused notice held when it went, so focus can stay nearby. */
  const orphanedAt = useRef<number | null>(null);

  const hold = useCallback((key: Hold, on: boolean) => {
    setHolds((current) => {
      if (current.has(key) === on) return current;
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const releaseFocus = useCallback((notice: HTMLElement) => {
    const notices = Array.from(stack.current?.querySelectorAll("[data-toast]") ?? []);
    orphanedAt.current = Math.max(0, notices.indexOf(notice));
  }, []);

  useLayoutEffect(() => {
    const at = orphanedAt.current;
    if (at === null) return;
    orphanedAt.current = null;
    // Focus that has already found somewhere to be is left there.
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const notices = stack.current?.querySelectorAll<HTMLElement>("[data-toast]") ?? [];
    const neighbour = notices[Math.min(at, notices.length - 1)];
    const target = neighbour?.querySelector<HTMLElement>("button") ?? cameFrom.current;
    target?.focus({ preventScroll: true });
  }, [shown]);

  // A notice that came before its drawing did is drawn once that arrives.
  // Another notice asks again, should the first fetch have failed.
  const [, itemArrived] = useState(0);
  useEffect(() => {
    if (shown.length === 0 || toastItem.loaded()) return;
    let alive = true;
    loadToastItem().then(
      () => alive && itemArrived((version) => version + 1),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [shown]);

  const paused = holds.size > 0;
  const ToastItem = toastItem.loaded();
  const item = (notice: Shown) =>
    ToastItem && (
      <ToastItem
        key={notice.id}
        notice={notice}
        paused={paused}
        dismiss={dismiss}
        hold={hold}
        releaseFocus={releaseFocus}
      />
    );

  return (
    <div
      ref={stack}
      // The modal layer makes every other child of the body inert. A notice is
      // not a competing dialog, and a failure is worth reading over one.
      data-ownbase-toasts=""
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from))
          cameFrom.current = from;
      }}
      // Placed in theme.css: under the header, or above an open dialog.
      className="pointer-events-none fixed z-[65] flex flex-col gap-2"
    >
      {/* Both regions outlive the notices inside them, so a screen reader is
          already watching when one arrives rather than meeting a new region.
          Failures come first, and each region adds at its end, so nothing
          arriving moves a Try again someone is reaching for. */}
      <div aria-live="assertive" className="flex flex-col gap-2">
        {shown.filter((notice) => notice.kind === "error").map(item)}
      </div>
      <div aria-live="polite" className="flex flex-col gap-2">
        {shown.filter((notice) => notice.kind !== "error").map(item)}
      </div>
    </div>
  );
}
