/**
 * What the main window's page may do beyond a plain page: which permissions
 * it is granted, what a screen share hands it, and where it may navigate.
 * These rules are the renderer's sandbox boundary, kept here, apart from the
 * window's placement and lifecycle, so they can be read and tested on their
 * own. Only Electron's types are used, so tests pass fakes.
 */

import type { DesktopCapturerSource, Session, Streams, WebContents } from "electron";

/**
 * Huddles need the microphone, screen share needs display capture, and
 * notifications need their own permission: refused, the renderer's
 * Notification reports "denied" and never shows. A huddle's stage goes full
 * screen; refused, its request never settles and the stage stays put.
 * Those are granted to our own renderer; everything else is refused.
 */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set([
  "media",
  "display-capture",
  "notifications",
  "fullscreen",
]);

/**
 * Whether a permission is granted: only to the app's own page, in its main
 * frame, and only one the app needs. The caller has already checked that the
 * asking contents are the main window's.
 */
export function grantsPermission(
  trusted: (url: string) => boolean,
  permission: string,
  url: string,
  mainFrame: boolean,
): boolean {
  return mainFrame && trusted(url) && ALLOWED_PERMISSIONS.has(permission);
}

export interface WindowSecurityOptions {
  /** The main window's contents now; a window made again replaces it. */
  window: () => WebContents | undefined;
  /** Whether an address is the app's own page. */
  trusted: (url: string) => boolean;
  /** True where the system's own picker chooses what to share (Wayland). */
  systemPicker: boolean;
  /** The choice made in the window's picker just before, or null. */
  takeScreenChoice: (audioRequested: boolean) => Streams | null;
  /** The screens and windows the system can share. */
  shareableSources: () => Promise<DesktopCapturerSource[]>;
}

/** Puts the rules above on a window's session and contents. */
export function guardWindow(
  session: Session,
  contents: WebContents,
  options: WindowSecurityOptions,
): void {
  const { window, trusted } = options;
  session.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(
      wc === window() &&
        grantsPermission(trusted, permission, details.requestingUrl, details.isMainFrame),
    );
  });
  session.setPermissionCheckHandler((wc, permission, _origin, details) => {
    return (
      wc === window() &&
      grantsPermission(trusted, permission, details.requestingUrl ?? wc.getURL(), true)
    );
  });
  // The window chose what to share in its own picker just before asking, so
  // no system picker is shown: the request shares that choice, or nothing.
  // Its sound goes only when the page asked for it and the picker allowed it.
  // On a Wayland desktop the system's picker opens when the screens are
  // asked for, and hands back only the one chosen there, or none.
  session.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.frame || !trusted(request.frame.url)) return callback({});
    if (!options.systemPicker)
      return callback(options.takeScreenChoice(request.audioRequested) ?? {});
    options.shareableSources().then(
      ([chosen]) => callback(chosen ? { video: chosen } : {}),
      () => callback({}),
    );
  });
  contents.on("will-navigate", (event) => {
    event.preventDefault();
  });
}
