import { createContext, useContext, useRef } from "react";
import { useStore } from "zustand";
import type { WorkspaceClient, WorkspaceState } from "@ownbase/client-core";
import type { ID } from "@ownbase/protocol";
import type { Platform } from "./platform.js";

export const PlatformContext = createContext<Platform | null>(null);
export const ClientContext = createContext<WorkspaceClient | null>(null);
/**
 * Opens a message, or with no message the conversation, in the workspace on
 * screen, so a link to one written in a message opens it there rather than
 * in another window of the app. `call`: a link to the conversation's call,
 * which offers to join it (K18).
 */
export const OpenMessageContext = createContext<
  ((channelId: ID, messageId?: ID, call?: boolean) => void) | null
>(null);

export function usePlatform(): Platform {
  const p = useContext(PlatformContext);
  if (!p) throw new Error("PlatformContext missing");
  return p;
}

export function useClient(): WorkspaceClient {
  const c = useContext(ClientContext);
  if (!c) throw new Error("ClientContext missing");
  return c;
}

/** Subscribe to a slice of the workspace replica. Components re-render only when their slice changes. */
export function useWorkspace<T>(selector: (s: WorkspaceState) => T): T {
  const client = useClient();
  return useStore(client.store, selector);
}

/** Whether two sets of parts hold the same values. */
export function sameParts<T extends object>(a: T, b: T): boolean {
  for (const key in b) if (!Object.is(a[key], b[key])) return false;
  return true;
}

/**
 * Several slices of the workspace replica at once, by name: what
 * `useWorkspace` for each would give, for one subscription. For what is drawn
 * hundreds of times, as a message row is: every change to the replica asks
 * every subscription whether its slice changed.
 */
export function useWorkspaceParts<T extends object>(selector: (s: WorkspaceState) => T): T {
  const last = useRef<T | null>(null);
  return useWorkspace((s) => {
    const parts = selector(s);
    if (last.current && sameParts(last.current, parts)) return last.current;
    last.current = parts;
    return parts;
  });
}
