import { useEffect, useState } from "react";
import { useWorkspace } from "../context.js";

/** How long the connection may be down before the message box says so: a blip says nothing. */
export const CONNECTION_NOTICE_MS = 3000;

/** How long "Back online" stays in a status region once it has been said. */
export const BACK_ONLINE_MS = 5_000;

/** Whether the device says it has no network, kept up to date. */
export function useDeviceOffline(): boolean {
  const [offline, setOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return offline;
}

/**
 * Why the workspace cannot be reached now, if it cannot: the device is
 * offline, or its connection dropped and is being made again.
 */
export function useConnectionDown(): "offline" | "reconnecting" | null {
  const reconnecting = useWorkspace((s) => s.status === "reconnecting");
  const offline = useDeviceOffline();
  return offline ? "offline" : reconnecting ? "reconnecting" : null;
}
