import { useContext, useSyncExternalStore } from "react";
import { ClientContext, PlatformContext } from "../context.js";

/** Stamped in by the web and desktop builds (IMP-08); not defined in tests or dev. */
declare const __OWNBASE_BUILD__: { inputs: string } | undefined;

/**
 * The hash of the files this client was built from, as its build stamped it,
 * or null when it was not built. Read when asked rather than once, so a test
 * can say which build it is.
 */
function ownWebBuild(): string | null {
  return typeof __OWNBASE_BUILD__ === "undefined" ? null : (__OWNBASE_BUILD__.inputs ?? null);
}

/**
 * Whether a browser tab was opened before the server it came from was
 * updated: that server hands out a client built from other files, and the
 * files this one loads later, such as Settings or Search, are gone. Never in
 * the desktop app, whose client is its own and is updated with the app; never
 * for a workspace on another server than the page's, since reloading brings
 * this page's client again; and not when either side does not know its build.
 */
export function newerClientServed(tab: {
  served: string | null;
  own: string | null;
  surface: "desktop" | "web";
  /** Whether the workspace's server is the one this page came from. */
  servesPage: boolean;
}): boolean {
  return (
    tab.surface === "web" &&
    tab.servesPage &&
    tab.served !== null &&
    tab.own !== null &&
    tab.served !== tab.own
  );
}

function servesPage(serverUrl: string): boolean {
  try {
    return new URL(serverUrl, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

const NO_CLIENT = () => () => {};

/**
 * `newerClientServed` for this tab, as the socket last said, and false
 * outside a workspace (the hosting dialog opens before one).
 */
export function useNewerClientServed(): boolean {
  const client = useContext(ClientContext);
  const platform = useContext(PlatformContext);
  const served = useSyncExternalStore(
    client ? client.store.subscribe : NO_CLIENT,
    () => client?.store.getState().servedWebBuild ?? null,
  );
  return newerClientServed({
    served,
    own: ownWebBuild(),
    surface: __OWNBASE_SURFACE__ === "desktop" || platform?.kind === "desktop" ? "desktop" : "web",
    servesPage: !!client && servesPage(client.baseUrl),
  });
}

type Prepare = () => void | Promise<void>;
const preparing: Record<"capture" | "persist", Set<Prepare>> = {
  capture: new Set(),
  persist: new Set(),
};

/**
 * Asks to be run before the page reloads for an update, as the desktop app's
 * close does (`Platform.onPrepareClose`): first every composer hands over
 * what was typed since its last save, then everything that keeps work on the
 * device writes it and waits for the write.
 */
export function onPrepareReload(phase: "capture" | "persist", prepare: Prepare): () => void {
  preparing[phase].add(prepare);
  return () => void preparing[phase].delete(prepare);
}

/** How the page reloads, as an object so a test can watch it. */
export const page = { reload: () => window.location.reload() };

/**
 * Reloads the page once drafts and unsent messages are saved on this device.
 * Resolves false, without reloading, when they could not be: what keeps them
 * says so and offers Retry, and the page stays as it is.
 */
export async function reloadKeepingWork(): Promise<boolean> {
  try {
    for (const capture of [...preparing.capture]) await capture();
    await Promise.all([...preparing.persist].map(async (persist) => persist()));
  } catch {
    return false;
  }
  page.reload();
  return true;
}
