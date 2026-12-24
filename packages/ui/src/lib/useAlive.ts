import { useEffect, useRef } from "react";

/** Whether this view is still on screen, for work that finishes after it may have closed. */
export function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}
