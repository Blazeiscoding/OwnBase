/**
 * What the main window's page may do beyond a plain page: which permissions
 * it is granted, what a screen share hands it, where it may navigate, and
 * which addresses a video may play from.
 * These rules are the renderer's sandbox boundary, kept here, apart from the
 * window's placement and lifecycle, so they can be read and tested on their
 * own. Only Electron's types are used, so tests pass fakes.
 */

import type { DesktopCapturerSource, Session, Streams, WebContents } from "electron";
import { ticketVideoUrl } from "./ipcBoundary.js";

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
function grantsPermission(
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

/**
 * How many addresses are kept; the one used longest ago goes first. A server
 * keeps an account's 16 newest media tickets, so this is every one of sixteen
 * workspaces. The server should be the one to forget an address: it says so,
 * and the page asks for another at once, where Chromium takes a refusal here
 * for a bad line and tries again for half a minute before the page hears.
 */
const VIDEO_ADDRESSES = 256;

/**
 * The only http(s) addresses a video, a sound or subtitles may load from: the
 * ones the window has just asked a workspace for and handed over.
 *
 * The page's own policy (renderer/index.html) cannot name them. It is fixed
 * before anyone signs in, so its `media-src` allows http and https in general,
 * and this is what keeps that to a video someone pressed. Without it, markup
 * that found its way into the page could load a video from anywhere, and so
 * tell its owner who opened a message and when. A redirect is asked about
 * again with the address it leads to, so it is refused as any other would be.
 */
export class VideoAddresses {
  private readonly handed = new Set<string>();

  /** Lets a video play from this address, and answers the address as it will be asked for. */
  allow(value: unknown): string {
    const url = ticketVideoUrl(value);
    this.use(url);
    if (this.handed.size > VIDEO_ADDRESSES) this.handed.delete(this.handed.values().next().value!);
    return url;
  }

  /**
   * Puts the rule on a session. It has to be there before a page loads, so the
   * app puts it on every session as the session is made. Electron keeps one
   * onBeforeRequest listener a session, and a second would silently take this
   * one's place: windowSecurity.test.ts fails if the app sets another.
   */
  guard(session: Session): void {
    session.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*"], types: ["media"] },
      ({ url }, answer) => {
        const known = this.handed.has(url);
        if (known) this.use(url);
        answer({ cancel: !known });
      },
    );
  }

  /** Moves an address to the end of the set, the last to go. */
  private use(url: string): void {
    this.handed.delete(url);
    this.handed.add(url);
  }
}

/** Puts the rules on permissions, screen shares and navigation on a window's session and contents. */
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
