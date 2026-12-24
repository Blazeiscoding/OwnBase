import { useEffect, useState } from "react";
import { BACK_ONLINE_MS, CONNECTION_NOTICE_MS, useConnectionDown } from "../lib/online.js";

/**
 * Says above the message box that the workspace cannot be reached, where
 * someone writing looks, rather than only in the sidebar, which a phone keeps
 * in its drawer. What is sent meanwhile waits and goes once it is back.
 */
export function ConnectionNotice() {
  const down = useConnectionDown();
  const [shown, setShown] = useState(false);
  /** Said for a moment once the workspace is back, after this notice said it was not. */
  const [back, setBack] = useState(false);
  useEffect(() => {
    if (!down) {
      if (!shown) return;
      setShown(false);
      setBack(true);
      return;
    }
    setBack(false);
    const timer = setTimeout(() => setShown(true), CONNECTION_NOTICE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change in the connection says anything
  }, [down]);
  useEffect(() => {
    if (!back) return;
    const timer = setTimeout(() => setBack(false), BACK_ONLINE_MS);
    return () => clearTimeout(timer);
  }, [back]);
  // The region is always there and only what is in it changes: one made
  // together with its words is often not read out (see Toast). A drop too
  // short for this notice has its return said by the sidebar.
  return (
    <div role="status">
      {back && <p className="sr-only">Back online</p>}
      {down && shown && (
        <p className="mb-2 flex items-center gap-2 rounded-lg bg-copper/10 px-3 py-2 text-[13px] text-ink-dim">
          <span
            aria-hidden="true"
            className="fc-fill size-1.5 shrink-0 animate-pulse rounded-full bg-copper"
          />
          <span>
            <span className="font-medium text-ink">
              {down === "offline" ? "You're offline." : "Reconnecting to the workspace…"}
            </span>{" "}
            Anything you send now goes out once you're connected again.
          </span>
        </p>
      )}
    </div>
  );
}
