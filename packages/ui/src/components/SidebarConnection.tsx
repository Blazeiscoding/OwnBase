import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "../context.js";
import { protocolMismatch } from "../lib/connection.js";
import { BACK_ONLINE_MS, CONNECTION_NOTICE_MS } from "../lib/online.js";
import { Swap } from "./Motion.js";

/** The connection's line under the workspace's name, while it is not simply online. */
export function SidebarConnection() {
  const connectionLabel = useConnectionLabel();
  const connectionSaid = useConnectionSaid(connectionLabel);
  return (
    <>
      {/* Always there, and only its words change: a status region made
          together with its words is often not read out (see Toast). */}
      <p role="status" className="sr-only">
        {connectionSaid}
      </p>
      {connectionLabel && (
        <p
          // Said by the region above.
          aria-hidden="true"
          className="mx-2 mt-2 flex items-center gap-2 rounded-lg bg-copper/10 px-2.5 py-1.5 text-[12px] font-medium text-copper"
        >
          <span className="fc-fill size-1.5 shrink-0 animate-pulse rounded-full bg-copper" />
          <Swap on={connectionLabel} text className="min-w-0">
            <span className="block truncate first-letter:uppercase">{connectionLabel}</span>
          </Swap>
        </p>
      )}
    </>
  );
}

/** What the connection is doing, while it is not simply online. */
function useConnectionLabel(): string | null {
  const status = useWorkspace((s) => s.status);
  const serverProtocol = useWorkspace((s) => s.serverProtocolVersion);
  if (status === "online") return null;
  if (status === "reconnecting" || status === "connecting") return "reconnecting…";
  if (status === "auth_failed") return "signed out";
  if (status === "protocol_mismatch") return protocolMismatch(serverProtocol).short;
  if (status === "password_change_required") return "Choose a new password to carry on";
  return "offline";
}

/**
 * What the sidebar's status region says: what is wrong with the connection,
 * or, for a moment once a dropped connection is back, that it is. Not on
 * first connecting, which is no news, and not after a drop long enough for
 * the message box's own notice, which says it there (ConnectionNotice):
 * a phone hides the sidebar in its drawer, and one "Back online" is enough.
 */
function useConnectionSaid(label: string | null): string {
  const online = useWorkspace((s) => s.status === "online");
  const [back, setBack] = useState(false);
  const seenOnline = useRef(false);
  /** When a connection that had been made dropped, while it is down. */
  const droppedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!online) {
      if (seenOnline.current && droppedAt.current === null) droppedAt.current = Date.now();
      setBack(false);
      return;
    }
    seenOnline.current = true;
    const dropped = droppedAt.current;
    droppedAt.current = null;
    if (dropped === null || Date.now() - dropped >= CONNECTION_NOTICE_MS) return;
    setBack(true);
    const timer = setTimeout(() => setBack(false), BACK_ONLINE_MS);
    return () => clearTimeout(timer);
  }, [online]);
  return label ?? (back ? "Back online" : "");
}
