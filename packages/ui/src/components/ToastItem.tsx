import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { isImeKey } from "../lib/textInput.js";
import { Icon } from "./Icon.js";
import type { Hold, Shown } from "./Toast.js";

/**
 * One notice on the screen: its countdown, its way out, and its buttons.
 * None is wanted before something has happened to report, so it stays out of
 * the first download; `ToastProvider` fetches it as the app starts.
 */

/** A success has been read by the time it goes; a failure is not guessed at. */
const SUCCESS_LIFETIME = 5000;
/**
 * One with something to do, such as Undo, stays longer: long enough to reach
 * its button from the keyboard or with a screen reader, not only the mouse.
 */
const ACTION_LIFETIME = 10_000;

export function ToastItem({
  notice,
  paused,
  dismiss,
  hold,
  releaseFocus,
}: {
  notice: Shown;
  paused: boolean;
  dismiss: (id: number) => void;
  hold: (key: Hold, on: boolean) => void;
  releaseFocus: (notice: HTMLElement) => void;
}) {
  const { id } = notice;
  const failed = notice.kind === "error";
  const messageId = useId();
  const element = useRef<HTMLDivElement>(null);
  const remaining = useRef(notice.action ? ACTION_LIFETIME : SUCCESS_LIFETIME);
  const [leaving, setLeaving] = useState(false);
  // It fades as its row folds away, so the notices after it slide up rather
  // than jump. One closed from the keyboard goes at once, so focus moves to
  // its neighbour while that is still where it was.
  const close = () => {
    const shown = element.current;
    if (
      !shown ||
      typeof shown.getAnimations !== "function" ||
      shown.querySelector(":focus-visible") ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      dismiss(id);
    else setLeaving(true);
  };
  const closeRef = useRef(close);
  closeRef.current = close;
  // Gone once its way out has played: theme.css's toast-out on the notice.
  useEffect(() => {
    if (!leaving) return;
    let alive = true;
    const out = element.current?.getAnimations() ?? [];
    void Promise.allSettled(out.map((animation) => animation.finished)).then(() => {
      if (alive) dismiss(id);
    });
    return () => {
      alive = false;
    };
  }, [dismiss, id, leaving]);

  useEffect(() => {
    // A failure stays until it is dealt with: it may be the only copy of news
    // the control that caused it is no longer on screen to carry.
    if (failed || paused) return;
    const startedAt = Date.now();
    const timer = setTimeout(() => closeRef.current(), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt));
    };
  }, [failed, paused]);

  useLayoutEffect(() => {
    const notice = element.current;
    // A layout cleanup runs while the notice is still in the document, so it
    // can still tell whether focus is about to leave with it.
    return () => {
      if (notice?.contains(document.activeElement)) releaseFocus(notice);
      hold(`pointer:${id}`, false);
      hold(`focus:${id}`, false);
    };
  }, [hold, id, releaseFocus]);

  return (
    <div className={`toast-slot ${leaving ? "is-leaving" : ""}`}>
      <div
        role="presentation"
        ref={element}
        data-toast={id}
        onPointerEnter={() => hold(`pointer:${id}`, true)}
        onPointerLeave={() => hold(`pointer:${id}`, false)}
        onFocus={() => hold(`focus:${id}`, true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            hold(`focus:${id}`, false);
        }}
        onKeyDown={(event) => {
          // Escape belongs to the notice holding focus, not to the side panel or
          // anything else listening further up.
          if (event.key !== "Escape" || event.defaultPrevented || isImeKey(event.nativeEvent))
            return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
        className={`pointer-events-auto flex animate-toast-in items-start gap-3 rounded-xl border bg-lifted p-3 text-sm text-ink shadow-[var(--shadow-float)] ${
          failed ? "border-alert/40" : "border-edge"
        }`}
      >
        <Icon
          name={failed ? "alert" : notice.kind === "info" ? "info" : "check"}
          size={16}
          className={`mt-0.5 ${
            failed ? "text-alert" : notice.kind === "info" ? "text-ink-dim" : "text-online"
          }`}
        />
        <p id={messageId} className="min-w-0 flex-1 leading-snug">
          {notice.message}
        </p>
        {notice.action && (
          <button
            type="button"
            aria-describedby={messageId}
            onClick={() => {
              void notice.action?.run();
              close();
            }}
            className="shrink-0 rounded-lg border border-edge px-2 py-1 text-xs font-semibold text-ink-dim transition-colors hover:border-ink-faint hover:text-ink"
          >
            {notice.action.label}
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss"
          // Several notices can be open at once; the message says which one.
          aria-describedby={messageId}
          onClick={close}
          className="shrink-0 rounded-lg p-1 text-ink-faint transition-colors hover:text-ink"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  );
}
