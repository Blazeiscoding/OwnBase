import type {
  CallKeyAction,
  DeviceStorage,
  HeldCallKeys,
  StoredOutbox,
} from "@ownbase/client-core";
import type {
  AskedQuestion,
  DesktopErrorCode,
  DesktopHosting,
  DesktopUpdates,
  DiscoveredServer,
  HostingStatus,
  ShareableSource,
  SystemMicrophones,
  UpdateStatus,
} from "@ownbase/protocol/desktop";
import { deviceStore, keepLocalDataOnce } from "./lib/deviceStore.js";
import type { SavedServer, SignInChange } from "@ownbase/client-core/savedSignIns";
import { parseDeepLink } from "./lib/deeplink.js";
import {
  closeWorkerNotifications,
  notificationOptions,
  onOpenLink,
  ShownNotifications,
  workerNotifications,
  type NotificationAbout,
  type WorkerNotifications,
} from "./lib/workerNotifications.js";

export type { NotificationAbout };

export type {
  AutoBackup,
  CallRelayDraft,
  CallRelaySetting,
  DiscoveredServer,
  HostedBackup,
  HostedWorkspace,
  HostedWorkspaces,
  HostingStart,
  HostingStatus,
  LastHosted,
  RestoreInventory,
  ShareableSource,
  StartedWorkspace,
  SystemMicrophoneDevice,
  UpdateStatus,
} from "@ownbase/protocol/desktop";

/**
 * Why a platform call failed, where the platform names it: the desktop app
 * gives each failure a code, which is what the UI acts on, never its words.
 */
export function failureCode(reason: unknown): DesktopErrorCode | undefined {
  const code = (reason as { code?: unknown } | null)?.code;
  return typeof code === "string" ? (code as DesktopErrorCode) : undefined;
}

/** What a refusal says, or `fallback` when it says nothing. */
export function failureMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

/** What did not happen, followed by what the refusal says, when it says anything. */
export function failureWithReason(failure: string, reason: unknown): string {
  const why = failureMessage(reason, "");
  return why ? `${failure} ${why}` : failure;
}

export type { SavedServer } from "@ownbase/client-core/savedSignIns";

/** One the app opened itself; see `Platform.systemMicrophone`. */
export interface OpenedSystemMicrophone {
  /** Its sound: mono Float32Arrays at `sampleRate`, then `{ ended }` if the device goes. */
  port: MessagePort;
  sampleRate: number;
  name: string;
  close: () => void;
}

/**
 * What the surrounding shell (Electron app, browser) provides to the UI.
 * Everything optional is absent where the shell cannot do it: the web client
 * has no LAN discovery or hosting.
 */
export interface Platform {
  /** "desktop" gets the frameless titlebar spacing; "web" does not. */
  kind: "desktop" | "web";
  /** Desktop close first captures current input, then awaits every account-scoped persistence owner. */
  onPrepareClose?: (
    phase: "capture" | "persist",
    prepare: () => void | Promise<void>,
  ) => () => void;
  storage: DeviceStorage & {
    /**
     * Makes one change to the saved sign-ins under `key` (`changeSavedServers`)
     * in one step no other tab's write can come between, and gives back the
     * sign-ins now stored: null when what is stored cannot be read, which is
     * left as it is. Without it, a change is a read and a separate write, kept
     * apart from other windows' only where the browser has `navigator.locks`.
     */
    changeSignIns?: (key: string, change: SignInChange) => Promise<SavedServer[] | null>;
  };
  /**
   * `tag` names what the notification is about. Windows of one browser that
   * show the same tag show one notification, so each window of an account
   * can tell about the same message without it appearing twice (IMP-03).
   */
  /**
   * `silent` when the app sounds the notification itself (K10), so the
   * system's sound does not play over it. A newer one with the same tag
   * replaces the one before, and sounds again unless silent. `about` names
   * the messages it tells of, for `closeNotifications`. `replaces` is the tag
   * the server's pushes give the same conversation: in a browser, a push shown
   * while no page was open closes as this one shows.
   */
  notify: (
    title: string,
    body: string,
    onClick?: () => void,
    options?: {
      tag?: string;
      silent?: boolean;
      about?: readonly NotificationAbout[];
      replaces?: string;
    },
  ) => void;
  /**
   * Closes every notification about messages that `isRead` now says were all
   * read, on this device or another: those this window showed, and in a
   * browser those its service worker shows, pushed while no page was open
   * included. Absent where nothing can be closed.
   */
  closeNotifications?: (isRead: (about: NotificationAbout) => boolean) => void;
  /** Hand a scoped download URL to the browser/OS; completion is managed there. */
  downloadFile?: (url: string) => Promise<void>;
  /**
   * Lets a video play from an address a workspace gave for it (`mediaUrl`),
   * and answers the address to play. Desktop only: the app refuses media from
   * any other. A browser plays by address only from the page's own origin.
   */
  allowVideo?: (url: string) => Promise<string>;
  /**
   * What waits, for the taskbar button, the dock and the tray (J16): mentions
   * counted, or a dot for other unread messages. Zeros clear them.
   */
  setUnread?: (badge: { count: number; dot: boolean }) => void;
  /**
   * The last lines of the desktop app's own log, failures in its main
   * process and a hosted workspace's warnings, for Diagnostics. The browser
   * has no such log.
   */
  appLogTail?: () => Promise<string[]>;
  /**
   * Files the desktop app finished saving, any download included, so the
   * window can say where each went. `show` opens its folder. Desktop only:
   * a browser shows its own downloads.
   */
  downloads?: {
    onSaved: (cb: (file: { name: string; show: () => Promise<void> }) => void) => () => void;
  };
  /** Paints the desktop window's own frame and title bar in the page's theme. */
  setWindowTheme?: (theme: "system" | "dark" | "light") => void;
  /**
   * The screens and windows this computer can share, for the app's own
   * picker. Desktop only: a browser shows its own when a huddle asks.
   */
  screenShare?: {
    /**
     * Every screen, and every window showing something, each with a picture
     * taken now, which can take seconds. `quick` answers at once from the
     * last such list, less what has closed since, or with null when there has
     * been none.
     */
    sources: (options?: { quick?: boolean }) => Promise<ShareableSource[] | null>;
    /**
     * Shares this one when the huddle next asks for a screen, with its sound
     * when `sound` is given and this computer can share it. Rejects, saying
     * why, when it has gone since it was listed.
     */
    choose: (id: string, options?: { sound?: boolean }) => Promise<void>;
    /**
     * Whether this computer can share a screen's sound, with the app's own
     * left out, so the picker offers it.
     */
    sound: boolean;
  };
  /**
   * Microphones the app opens itself, the way other apps on this computer
   * open them, rather than through the browser. Desktop on Windows only,
   * where the browser opens a microphone raw, which leaves out the sound
   * effects set up in Windows.
   */
  systemMicrophone?: {
    /** Every microphone the system has, and its default; none where the app cannot open them. */
    list: () => Promise<SystemMicrophones>;
    /** Opens one by the system's id for it. Rejects, saying why, when it will not start. */
    open: (id: string) => Promise<OpenedSystemMicrophone>;
  };
  /**
   * The call keys working while another app is in front (K16). Desktop only:
   * a browser hears keys only while its tab is in front. `set` holds them
   * while in a call, or lets them go with null, and resolves the ones another
   * app holds; `onTaken` hears that list again whenever it changes.
   */
  callKeys?: {
    set: (keys: HeldCallKeys | null) => Promise<CallKeyAction[]>;
    onPress: (cb: (action: CallKeyAction) => void) => () => void;
    onTaken: (cb: (taken: CallKeyAction[]) => void) => () => void;
  };
  /** Subscribe to LAN server discovery. Returns unsubscribe. Desktop only. */
  discoverLan?: (cb: (servers: DiscoveredServer[]) => void) => () => void;
  /**
   * Links to join a workspace or open a message: ownbase:// ones in the
   * desktop app, and the address a browser was opened at.
   */
  deepLinks?: {
    consumePending: () => Promise<string | null>;
    /** Links arriving while the app is already running. */
    subscribe: (cb: (url: string) => void) => () => void;
  };
  /**
   * Running a workspace server inside this app. Desktop only. Its status is
   * followed through `subscribe`; `openAtLogin` is null where the OS cannot
   * open OwnBase at sign-in.
   */
  hosting?: Omit<DesktopHosting, "openAtLogin"> & {
    subscribe: (cb: (status: HostingStatus) => void) => () => void;
    openAtLogin: DesktopHosting["openAtLogin"] | null;
  };
  /**
   * The app's own new versions. Desktop only, and only in a copy the Release
   * workflow built: `install` on Windows, `notify` on the Mac, which says a
   * version is out and where to get it.
   */
  updates?: Telling<DesktopUpdates, "later" | "reportCall" | "openDownloadPage"> & {
    mode: "install" | "notify";
    subscribe: (cb: (status: UpdateStatus) => void) => () => void;
    /** The tray's "Restart to update", which the window asks about or explains. */
    onRestartAsked: (cb: () => void) => () => void;
  };
  /**
   * What the desktop app's main process asks or says in the window's own
   * dialogs and notices, rather than native boxes. Desktop only.
   */
  windowDialogs?: {
    onAsk: (cb: (question: AskedQuestion) => void) => () => void;
    onWithdraw: (cb: (id: number) => void) => () => void;
    onNotice: (cb: (message: string) => void) => () => void;
    /** The question is on screen; from now the main process waits for the person. */
    shown: (id: number) => void;
    answer: (id: number, index: number) => void;
  };
}

/**
 * Calls that only tell the desktop app something: nothing waits for them, and
 * the platform lets a failure go, since it changes nothing on screen.
 */
type Telling<T, K extends keyof T> = Omit<T, K> & {
  [P in K]: T[P] extends (...args: infer A) => Promise<void> ? (...args: A) => void : never;
};

/** Browser fallback platform — used by the web client and in dev. */
export function webPlatform(): Platform {
  const device = deviceStore();
  const keepLocalData = keepLocalDataOnce();
  let workers: WorkerNotifications | undefined;
  const shown = new ShownNotifications<Notification>();
  return {
    kind: "web",
    downloadFile: async (url) => {
      // A failed redemption must not replace the workspace page. Downloads
      // from an attachment response are handed to the browser's download UI.
      const frame = document.createElement("iframe");
      frame.hidden = true;
      frame.title = "File download";
      frame.referrerPolicy = "no-referrer";
      frame.src = url;
      document.body.append(frame);
      setTimeout(() => frame.remove(), 300_000);
    },
    // One merge at a time for every tab of this site, in IndexedDB where the
    // browser has it (F01); see `deviceStore`.
    storage: {
      get: async <T>(key: string, options?: { strict?: boolean }) => {
        try {
          const raw = await device.read(key);
          return raw === null ? null : (JSON.parse(raw) as T);
        } catch (error) {
          if (options?.strict) throw error;
          return null;
        }
      },
      set: async (key, value) => {
        await device.apply(key, { kind: "set", value });
      },
      initialize: (key, value) => device.apply(key, { kind: "initialize", value }),
      mergeOutbox: (key, changes, enveloped) => {
        if (changes.put.length > 0) keepLocalData();
        return device.apply(key, { kind: "outbox", changes, enveloped }) as Promise<StoredOutbox>;
      },
      watchOutbox: (key, cb) => device.watch(key, cb),
      mergeDrafts: (key, changes, enveloped) =>
        device.apply(key, { kind: "drafts", changes, enveloped }) as Promise<
          Record<string, string>
        >,
      watchDrafts: (key, cb) => device.watch(key, cb),
      mergeRecord: (key, changes) =>
        device.apply(key, { kind: "record", changes }) as Promise<Record<string, string>>,
      watchRecord: (key, cb) => device.watch(key, cb),
      trustAddress: (key, address) =>
        device.apply(key, { kind: "trust", address }) as Promise<string[] | null>,
      changeSignIns: (key, change) =>
        device.apply(key, { kind: "signIns", change }) as Promise<SavedServer[] | null>,
    },
    notify: (title, body, onClick, options) => {
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      let note: Notification;
      try {
        shown.closeTag(options?.tag);
        note = new Notification(title, notificationOptions(body, options));
      } catch {
        // Android's Chrome shows only what a service worker asks for.
        if (navigator.serviceWorker) {
          workers ??= workerNotifications(navigator.serviceWorker);
          void workers.show(title, body, onClick, options);
          // And the server's push about the same conversation, as below.
          if (options?.replaces)
            void closeWorkerNotifications(navigator.serviceWorker, options.replaces);
        }
        return;
      }
      shown.add(note, options);
      if (options?.replaces && navigator.serviceWorker)
        void closeWorkerNotifications(navigator.serviceWorker, options.replaces);
      if (onClick) {
        note.onclick = (event) => {
          event.preventDefault();
          window.focus();
          onClick();
          note.close();
        };
      }
    },
    closeNotifications: (isRead) => {
      shown.close(isRead);
      if (navigator.serviceWorker) void closeWorkerNotifications(navigator.serviceWorker, isRead);
    },
    deepLinks: {
      consumePending: async () => takeLinkFromAddress(),
      subscribe: (cb) => {
        // A link pasted into the address bar of a page already open changes
        // only the fragment, which loads nothing.
        const onHashChange = () => {
          const link = takeLinkFromAddress();
          if (link) cb(link);
        };
        window.addEventListener("hashchange", onHashChange);
        // A click on a push the server sent, while this page was behind others.
        const stopLinks = navigator.serviceWorker
          ? onOpenLink(navigator.serviceWorker, (link) => {
              if (parseDeepLink(link)) cb(link);
            })
          : undefined;
        return () => {
          window.removeEventListener("hashchange", onHashChange);
          stopLinks?.();
        };
      },
    },
  };
}

/**
 * The link this page was opened at, such as <server>/#/join/<code>. It is taken
 * out of the address once read, so a reload does not act on it again and an
 * invite code does not stay in the address bar or the history.
 */
function takeLinkFromAddress(): string | null {
  const { href, pathname, search } = window.location;
  const link = parseDeepLink(href);
  // A conversation's link is this page's own address for it, which its
  // routing reads; taken out, every move between conversations would be lost.
  // A link to its call (K18) is taken, to offer the call once; opening the
  // conversation writes its address back.
  if (!link || (link.kind === "conversation" && !link.call)) return null;
  history.replaceState(history.state, "", pathname + search);
  return href;
}
