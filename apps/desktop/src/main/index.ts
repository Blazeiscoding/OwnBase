import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  type IpcMainInvokeEvent,
  Menu,
  MessageChannelMain,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  safeStorage,
  screen,
  type Session,
  shell,
  Tray,
} from "electron";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Bonjour, Service } from "bonjour-service";
import {
  DEEP_LINK_PROTOCOL,
  MDNS_SERVICE_TYPE,
  isIconVersion,
  isLinkableAddress,
  type DiscoveryTxt,
} from "@ownbase/protocol";
import {
  TITLE_BAR_HEIGHT,
  type DesktopCapabilities,
  type DiscoveredServer,
  type WindowQuestion,
} from "@ownbase/protocol/desktop";
import type { OutboxChanges } from "@ownbase/client-core/outbox";
import type { DraftChanges } from "@ownbase/client-core/drafts";
import { applyRecordChanges, isRecordChanges } from "@ownbase/client-core/records";
import { addTrustedAddress } from "@ownbase/client-core/trustedAddresses";
import {
  CHANNELS,
  capabilitiesArgument,
  MICROPHONE_PORT_CHANNEL,
  type EventName,
  type Events,
  type WindowTheme,
} from "../shared/bridge.js";
import createBackupWorker from "./backupWorker?nodeWorker";
import type { BackupJob, BackupReply } from "./backupWorker.js";
import { createSettingsStorage, ownSettings as movedOut } from "./settings.js";
import type { CredentialProtector } from "./credentials.js";
import { ClosePreparation } from "./closePreparation.js";
import { CallKeyHolder } from "./callKeys.js";
import {
  answering,
  appRecipients,
  rendererUrlTrust,
  settingKey,
  ticketDownloadUrl,
  type Handlers,
} from "./ipcBoundary.js";
import { writeGateReport } from "./releaseGate.js";
import {
  PlaceCheckpoint,
  RENDERER_RECOVERY,
  RendererRecovery,
  isRendererLoadFailure,
} from "./rendererRecovery.js";
import {
  ScreenChoice,
  SourceList,
  THUMBNAIL_SIZE,
  findSource,
  screenSoundSupported,
  systemScreenPicker,
} from "./screenShare.js";
import { SystemMicrophones, isEndpointId } from "./microphone.js";
import { mergeOutboxSetting } from "./outboxStorage.js";
import { mergeDraftsSetting } from "./draftsStorage.js";
import { HOSTING_KEYS, createHostingService, type LoginItem } from "./hostingService.js";
import { backupTrayItems } from "./trayBackups.js";
import {
  autostartFile,
  linuxLoginItem,
  loginItemOptions,
  loginItemProblem,
  openedAtLogin,
} from "./loginItem.js";
import { isWindowTheme, themeOfAppearance, windowColours } from "./windowTheme.js";
import { MIN_WINDOW_SIZE, WINDOW_PLACE_KEY, placeToOpen, placeToSave } from "./windowPlace.js";
import {
  ZOOM_KEY,
  nextZoomLevel,
  savedZoomLevel,
  wheelZoomStep,
  zoomStep,
  type ZoomStep,
} from "./zoomKeys.js";
import { SavedDownloads } from "./savedDownloads.js";
import { contextMenuItems } from "./contextMenu.js";
import { appMenuTemplate } from "./appMenu.js";
import { devSwitches } from "./devSwitches.js";
import { readerLocale, systemHourCycle } from "./regionalFormat.js";
import { DOWNLOAD_PAGE, HOUR_MS, Updates, systemUpdates } from "./updates.js";
import { WindowQuestions } from "./windowQuestions.js";
import { appLog, logTail, serverLogStream, uncaughtMonitor } from "./appLog.js";
import { UnreadIndicator, electronSurfaces, readUnread } from "./unreadBadge.js";
import {
  FEED_FILE,
  appImageUpdater,
  latestOnR2,
  nsisUpdater,
  updateLog,
  updaterFeed,
} from "./updateFeed.js";

/** Set when the Release workflow built this copy (electron.vite.config.ts). */
declare const __OWNBASE_RELEASE__: boolean | undefined;
const isRelease = typeof __OWNBASE_RELEASE__ !== "undefined" && __OWNBASE_RELEASE__;

const { rendererUrl: devRendererUrl, fakeMedia } = devSwitches(process.env, {
  packaged: app.isPackaged,
  release: isRelease,
});
const appEnv = (name: string): string | undefined => process.env[`OWNBASE_${name}`];
const isTest = appEnv("TEST") === "1";
app.setName("OwnBase");
// Settings, credentials and hosted databases live in %APPDATA%\OwnBase (and
// the same under ~/Library/Application Support and ~/.config).
app.setPath("userData", appEnv("USER_DATA_DIR") ?? join(app.getPath("appData"), "OwnBase"));
/**
 * What fails in the main process, and a hosted workspace's warnings, in
 * ownbase.log beside the settings: a packaged app has no console to show them.
 */
const log = appLog(join(app.getPath("userData"), "ownbase.log"));
// Sees an uncaught exception and writes it down; handles nothing, so a crash looks as it always has.
process.on("uncaughtExceptionMonitor", uncaughtMonitor(log));
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** What waits, on the taskbar button, the dock and the tray (unreadBadge.ts). */
const unread = new UnreadIndicator(
  electronSurfaces({
    platform: process.platform,
    file: (name) => trayImagePath(name),
    image: (path) => nativeImage.createFromPath(path),
    window: () => mainWindow,
    dock: app.dock,
    tray: () => tray,
  }),
);
/** The app's own page, as the main window loads it. */
const rendererUrl =
  devRendererUrl ?? pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
const trustedRenderer = rendererUrlTrust(rendererUrl);
/**
 * Tells the app's window something, and no other window (F09): what is
 * pushed here includes invite links and hosting.
 */
function push<E extends EventName>(event: E, payload: Events[E]): void {
  for (const win of appRecipients(mainWindow, trustedRenderer))
    win.webContents.send(event, payload);
}
let rendererReady = false;
let quitReady = false;
let quitTask: Promise<void> | null = null;

/** The browser's fake microphone and camera stand in for real ones, for tests. */
if (fakeMedia) {
  app.commandLine.appendSwitch("remote-debugging-port", "9222");
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
}

// ---------- ownbase:// deep links ----------

/** Held until a window exists to receive it (cold start via a link). */
let pendingDeepLink: string | null = null;

function deliverDeepLink(url: string): void {
  pendingDeepLink = url;
  const win = showMainWindow();
  if (win && rendererReady && appRecipients(win, trustedRenderer).length > 0) {
    pendingDeepLink = null;
    push("deeplink", url);
  }
}

function deepLinkFromArgv(argv: string[]): string | null {
  return argv.find((a) => a.startsWith(`${DEEP_LINK_PROTOCOL}://`)) ?? null;
}

// OwnBase never runs without Chromium's sandbox. The AppImage's launcher,
// which electron-builder writes, adds --no-sandbox where the system refuses
// the user namespaces the sandbox needs, as Ubuntu 24.04 does for a program
// with no AppArmor profile; the .deb installs one. So the installed app says
// why and stops instead of opening unprotected, once it is ready: before
// then a Linux error box only goes to stderr. A copy run from source may
// still be started that way, as a container sometimes needs.
const unsandboxed =
  process.platform === "linux" && app.isPackaged && app.commandLine.hasSwitch("no-sandbox");
if (unsandboxed) {
  console.error("OwnBase was started with --no-sandbox, and does not run without its sandbox.");
  void app.whenReady().then(() => {
    dialog.showErrorBox(
      "OwnBase can't open safely here",
      "This system doesn't let OwnBase use Chromium's sandbox, which keeps what web pages and " +
        "messages run away from the rest of your computer, so OwnBase won't open without it.\n\n" +
        "On Ubuntu 24.04 and later, install the .deb from ownbase.site instead of the AppImage. " +
        "It sets up what the sandbox needs.",
    );
    app.exit(1);
  });
}

// A second launch must hand its link to the running instance, not open a
// second window with its own embedded server.
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    const url = deepLinkFromArgv(argv);
    if (url) deliverDeepLink(url);
    else showMainWindow();
  });
}

// macOS delivers links through this event rather than argv.
app.on("open-url", (event, url) => {
  event.preventDefault();
  deliverDeepLink(url);
});

if (!isTest && devRendererUrl && process.platform === "win32") {
  // In dev the executable is electron.exe, so the protocol must point at it
  // plus this project's entry, or Windows would launch a bare Electron.
  app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL, process.execPath, [
    join(import.meta.dirname, "../.."),
  ]);
} else if (!isTest) {
  app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
}

/** Where the page is, kept here so a recovery can put it back (F08). */
let place = new PlaceCheckpoint(trustedRenderer);

// ---------- the huddle's screen picker ----------

// The picker is the app's own: it lists every screen and window with a
// picture of each, then names the one chosen, which the getDisplayMedia
// request after it shares.
const screenSources = new SourceList((pictures) =>
  desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: pictures ? THUMBNAIL_SIZE : { width: 0, height: 0 },
    fetchWindowIcons: pictures,
  }),
);
const screenChoice = new ScreenChoice();
const screenSound = screenSoundSupported(process.platform, process.getSystemVersion());
const systemPicker = systemScreenPicker(process.platform, process.env);

// ---------- microphones opened as other apps open them (Windows) ----------

// Chromium opens a microphone raw where it can, which leaves out the sound
// effects set up in Windows; the page asks for one opened the ordinary way
// when it wants none of the browser's own processing (see microphone.ts).
// Not where fake devices stand in for real ones, nor with
// OWNBASE_SYSTEM_MICROPHONE=0, which leaves every microphone to the browser.
const microphoneHelper = (() => {
  if (process.platform !== "win32" || fakeMedia || appEnv("SYSTEM_MICROPHONE") === "0") return null;
  const path = app.isPackaged
    ? join(process.resourcesPath, "native", "ownbase-microphone.exe")
    : join(import.meta.dirname, "../../native/bin/ownbase-microphone.exe");
  return existsSync(path) ? path : null;
})();
const microphones = new SystemMicrophones(microphoneHelper);

// ---------- settings and OS-protected saved sign-ins ----------

const credentialProtector: CredentialProtector = {
  isAvailable: () =>
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- sync safeStorage until the planned move to its async API (O28)
    safeStorage.isEncryptionAvailable() &&
    (process.platform !== "linux" ||
      !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())),
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- sync safeStorage until the planned move to its async API (O28)
  encryptString: (value) => safeStorage.encryptString(value),
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- sync safeStorage until the planned move to its async API (O28)
  decryptString: (value) => safeStorage.decryptString(value),
};
/** What the window keeps, under whatever names it chooses. */
const settings = createSettingsStorage(
  join(app.getPath("userData"), "settings.json"),
  credentialProtector,
);
/** What the main process keeps for itself, out of the window's reach. */
const ownSettings = movedOut(
  createSettingsStorage(join(app.getPath("userData"), "app-settings.json"), credentialProtector),
  settings,
  [...HOSTING_KEYS, WINDOW_PLACE_KEY, ZOOM_KEY],
);
const closePreparation = new ClosePreparation();

/** Input stays in the live window until its owners and settings have acknowledged it (N03). */
async function prepareLocalWrites(win: BrowserWindow | null, forQuit: boolean): Promise<boolean> {
  for (;;) {
    if (win && !win.isDestroyed()) win.setEnabled(false);
    try {
      const active = win && !win.isDestroyed() ? win : null;
      await closePreparation.prepare(
        active?.webContents.id ?? null,
        (id) => {
          if (!active || appRecipients(active, trustedRenderer).length === 0)
            throw new Error("Unavailable window");
          active.webContents.send("window:prepareClose", id);
        },
        () => settings.drain(),
      );
      return true;
    } catch {
      if (win && !win.isDestroyed()) {
        win.setEnabled(true);
        if (!isTest) win.show();
      }
      const KEEP = 0;
      const LEAVE = 1;
      const choice = await askInWindow(
        {
          title: "Keep OwnBase open so you can copy what you wrote?",
          detail:
            "OwnBase could not save some drafts or messages waiting to send. Retry saving, or keep the window open and copy your words. If you leave without saving, that writing may be lost.",
          buttons: [
            { label: "Keep open to copy", tone: "quiet" },
            { label: forQuit ? "Quit without saving" : "Close without saving", tone: "danger" },
            { label: "Retry saving", tone: "primary" },
          ],
          cancel: KEEP,
          focus: KEEP,
        },
        { type: "warning", title: "Some of your writing is not saved" },
      );
      if (choice === KEEP) return false;
      if (choice === LEAVE) return true;
    }
  }
}

// ---------- the window's own colours ----------

/** The theme the window's frame was last told, kept for the next start's first frame. */
const WINDOW_THEME_KEY = "windowTheme";
let windowTheme: WindowTheme = "system";
/** The window's last size and place (windowPlace.ts), read at startup and kept as it moves. */
let savedWindowPlace: unknown = null;
/** Saves the open window's place now rather than after its pause; null without a window. */
let saveWindowPlaceNow: (() => void) | null = null;
/** The page's zoom level (zoomKeys.ts), read at startup and kept as the keys change it. */
let savedZoom = 0;
/** The locale the page writes dates and times in (regionalFormat.ts), worked out at startup. */
let pageLocale: string | null = null;

/** A setting the main process keeps for the window itself; a failure costs only that setting. */
function keepWindowSetting(key: string, value: unknown): void {
  void ownSettings.set(key, value).catch((error: unknown) => {
    void log.error(`OwnBase: could not save ${key}.`, error);
  });
}

/**
 * The window's background and title bar overlay in the page's theme: when the
 * theme is chosen, and, for the system's choice, when the system changes.
 */
function paintWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const colours = windowColours(windowTheme, nativeTheme.shouldUseDarkColors);
  win.setBackgroundColor(colours.background);
  // Only Windows and Linux draw the window buttons on an overlay.
  if (process.platform !== "darwin")
    win.setTitleBarOverlay({
      color: colours.background,
      symbolColor: colours.symbols,
      height: TITLE_BAR_HEIGHT,
    });
}
nativeTheme.on("updated", paintWindow);

// ---------- LAN discovery (mDNS browse) ----------

/** Null until the first window is on its way: the package loads only then. */
let bonjour: Bonjour | null = null;
const discovered = new Map<string, Service>();

/** What the Join screen lists: each advertisement at an address a link can reach. */
function discoveredServers(): DiscoveredServer[] {
  return [...discovered.values()].flatMap((s) => {
    const host = pickAddress(s.addresses ?? []);
    if (!host) return [];
    const txt = (s.txt ?? {}) as Partial<DiscoveryTxt>;
    return [
      {
        name: txt.name ?? s.name,
        host,
        port: s.port,
        serverVersion: txt.ver ?? "?",
        ...(txt.inst ? { instanceId: txt.inst } : {}),
        // Anyone on the network can announce anything, and this goes into a
        // request to the address it came from.
        ...(isIconVersion(txt.icon) ? { iconVersion: txt.icon } : {}),
      },
    ];
  });
}

/**
 * IPv4 when there is one, which every network and browser handles; otherwise
 * an IPv6 address a link can carry. Null when the only addresses are
 * link-local IPv6, which work only with an interface no URL can name.
 */
function pickAddress(addresses: string[]): string | null {
  return (
    addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ??
    addresses.find((a) => a.includes(":") && isLinkableAddress(a)) ??
    null
  );
}

async function startDiscovery(): Promise<void> {
  const { Bonjour } = await import("bonjour-service");
  // OwnBase quit meanwhile, and nothing would close this.
  if (quitReady) return;
  bonjour = new Bonjour();
  const browser = bonjour.find({ type: MDNS_SERVICE_TYPE });
  const seen = (service: Service) => {
    discovered.set(service.fqdn, service);
    push("lan:servers", discoveredServers());
  };
  browser.on("up", seen);
  // A workspace announcing again under the same name, as when its icon
  // changes, is the same service with a new record, not a new one.
  browser.on("txt-update", seen);
  browser.on("srv-update", seen);
  browser.on("down", (service) => {
    discovered.delete(service.fqdn);
    push("lan:servers", discoveredServers());
  });
}

// ---------- hosting ----------

/**
 * Runs a backup, check or restore on a worker thread, so the window and the
 * hosted server keep answering while SQLite copies or checks the database.
 * When `signal` aborts, as stopping a hosted server does to a copy it was
 * making, the worker is ended and the half-made copy is left for the next
 * one into that folder to remove.
 */
function inWorker<T>(job: BackupJob, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = createBackupWorker({ workerData: job });
    let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      reject(signal!.reason);
      void worker.terminate();
    };
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (reply: BackupReply) => {
      signal?.removeEventListener("abort", abort);
      settled = true;
      if (reply.ok) resolve(reply.result as T);
      else reject(new Error(reply.message));
    });
    worker.once("error", (error) => {
      signal?.removeEventListener("abort", abort);
      if (settled) return;
      settled = true;
      reject(error);
    });
    worker.once("exit", (code) => {
      signal?.removeEventListener("abort", abort);
      if (settled) return;
      settled = true;
      reject(new Error(`The backup stopped before it finished. Try again. Exit code ${code}.`));
    });
  });
}

/**
 * The OS opens only an installed app at sign-in: a copy run from source would
 * register Electron itself. Tests must never register the real app with the
 * OS, so they get a stand-in. On Linux the app writes its own autostart
 * entry, for the AppImage the person opened ($APPIMAGE, which the AppImage's
 * runtime sets) or the installed app, and writes it again at each start
 * while it is on, so it follows an AppImage that was moved.
 */
const loginItem: LoginItem | null = (() => {
  if (!app.isPackaged || !["win32", "darwin", "linux"].includes(process.platform)) return null;
  if (isTest) {
    let open = false;
    return { get: () => open, set: (next) => void (open = next) };
  }
  if (process.platform === "linux") {
    const item = linuxLoginItem(
      autostartFile(process.env, app.getPath("home")),
      process.env.APPIMAGE || process.execPath,
    );
    try {
      if (item.get()) item.set(true);
    } catch {
      // Unwritable, the entry stays as it was; turning it on again says why.
    }
    return item;
  }
  const options = loginItemOptions(process.platform);
  return {
    get: () => app.getLoginItemSettings(options).openAtLogin,
    set: (open) => {
      app.setLoginItemSettings({ openAtLogin: open, ...options });
      const problem = loginItemProblem(process.platform, open, app.getLoginItemSettings(options));
      if (problem) throw new Error(problem);
    },
  };
})();

const hosting = createHostingService({
  settings: ownSettings,
  credentials: credentialProtector,
  dataRoot: join(app.getPath("userData"), "hosted"),
  serverLog: () => serverLogStream(log.write),
  cloudflaredFolder: join(app.getPath("userData"), "cloudflared"),
  webDistPath: app.isPackaged
    ? join(process.resourcesPath, "web")
    : join(import.meta.dirname, "../../../web/dist"),
  inWorker,
  freeBytes: async (dir) => {
    const info = await statfs(dir);
    return info.bavail * info.bsize;
  },
  openPath: (path) => shell.openPath(path),
  chooseFolder: async ({ title, buttonLabel, create }) => {
    const options = {
      title,
      buttonLabel,
      properties: (create ? ["openDirectory", "createDirectory"] : ["openDirectory"]) as (
        "openDirectory" | "createDirectory"
      )[],
    };
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const choice = owner
      ? await dialog.showOpenDialog(owner, options)
      : await dialog.showOpenDialog(options);
    return choice.canceled ? null : (choice.filePaths[0] ?? null);
  },
  backgroundAvailable: () => !!tray && !tray.isDestroyed(),
  loginItem,
  onChange: () => {
    push("hosting:changed", hosting.status());
    updateTray();
  },
});

// ---------- updates ----------

/**
 * Only a copy the Release workflow built looks for new versions: one built
 * anywhere else is not the version it would replace, and tests and the
 * installer gates never do. All read dl.ownbase.site (updateFeed.ts). The
 * Windows app and the AppImage install new versions; the Mac app and the
 * .deb say one is out (systemUpdates in updates.ts).
 */
const { mode: updateMode, feed: updateFeed } = ((): ReturnType<typeof systemUpdates> => {
  if (!app.isPackaged || !isRelease || appEnv("RELEASE_GATE_REPORT") || isTest)
    return { mode: "none", feed: null };
  return systemUpdates(process.platform, process.env);
})();
const logUpdates = updateLog(join(app.getPath("userData"), "updates.log"));
const fetchUpdates = (url: string, init: RequestInit) => net.fetch(url, init);
const installer = updateFeed
  ? updaterFeed(
      logUpdates,
      fetchUpdates,
      app.getVersion(),
      updateFeed === "appImage" ? appImageUpdater : nsisUpdater,
      FEED_FILE[updateFeed],
    )
  : null;
const updates = new Updates({
  mode: updateMode,
  version: app.getVersion(),
  now: Date.now,
  settings: ownSettings,
  ...(installer ? { feed: installer } : {}),
  latest: () => latestOnR2(fetchUpdates, app.getVersion()),
  hosting: () => {
    const status = hosting.status();
    return {
      running: status.running,
      ...(status.workspaceName ? { workspaceName: status.workspaceName } : {}),
      ...(status.startsOnLaunch ? { startsOnLaunch: true } : {}),
    };
  },
  // Through the same quit as any other, so drafts and messages waiting to
  // send are saved and hosting stops; then the installer runs and opens it.
  install: () => quitOwnBase(true, () => installer?.quitAndInstall()),
  onChange: (status) => {
    push("updates:changed", status);
    updateTray();
  },
  log: logUpdates,
});

/** The tray asked for a restart that the window has not picked up yet. */
let pendingRestartAsk = false;

/**
 * "Restart to update" from the tray. When it needs a question answered, or
 * cannot happen yet, the window opens and asks or says why in its own dialog
 * and notices, as its own button does.
 */
async function restartFromTray(): Promise<void> {
  const answer = await updates.restart();
  if (answer.restarting) return;
  pendingRestartAsk = true;
  const win = showMainWindow();
  if (win && rendererReady && appRecipients(win, trustedRenderer).length > 0) {
    pendingRestartAsk = false;
    push("updates:restartAsked", null);
  }
}

/** What this copy of the app can do, handed to the window as it is made. */
const capabilities: Omit<DesktopCapabilities, "readerLocale"> = {
  screenSound,
  systemScreenPicker: systemPicker,
  systemMicrophone: microphoneHelper !== null,
  openAtLogin: loginItem !== null,
  updates: updateMode,
};

/** The call keys while another app is in front (K16). */
const callKeys = new CallKeyHolder(
  globalShortcut,
  (action) => push("callKeys:pressed", action),
  (taken) => push("callKeys:taken", taken),
);

/** Files saved in this run, for the window to say where each went. */
const savedDownloads = new SavedDownloads((path) => shell.showItemInFolder(path));
/** Sessions already followed, since a window made again shares the one before. */
const followedSessions = new WeakSet<Session>();

// ---------- every call the window makes ----------

const handlers: Handlers<IpcMainInvokeEvent> = {
  "unread:set": (_event, value) => unread.set(readUnread(value)),
  "diagnostics:logTail": () => logTail(log.path, 50),
  "file:download": (_event, value) => {
    if (!mainWindow) throw new Error("Invalid download request");
    mainWindow.webContents.downloadURL(ticketDownloadUrl(value));
  },
  "file:showInFolder": (_event, id) => savedDownloads.show(id),
  "storage:get": (_event, key, options) =>
    settings.get(settingKey(key), {
      strict: (options as { strict?: unknown } | undefined)?.strict === true,
    }),
  "storage:set": (_event, key, value) => settings.set(settingKey(key), value),
  // Stores a value only where none is, in the settings queue every write
  // shares, so a window that read nothing cannot replace another's (GL-01).
  "storage:initialize": (_event, key, value) =>
    settings.update(settingKey(key), (current) =>
      current === null || current === undefined ? value : current,
    ),
  // An approved address joins the trusted ones in the same queue, so two
  // approvals at once both keep theirs (Q02).
  "storage:trustAddress": async (_event, key, address) => {
    if (typeof address !== "string") throw new Error("Invalid workspace address.");
    let addresses: string[] | null = null;
    await settings.update(settingKey(key), (current) => {
      const change = addTrustedAddress(current, address);
      addresses = change.addresses;
      return change.value;
    });
    return addresses;
  },
  "storage:mergeOutbox": async (_event, key, changes, enveloped) =>
    (
      await mergeOutboxSetting(
        settings,
        settingKey(key),
        changes as OutboxChanges,
        enveloped === true,
      )
    ).outbox,
  "storage:mergeDrafts": async (_event, key, changes, enveloped) =>
    (
      await mergeDraftsSetting(
        settings,
        settingKey(key),
        changes as DraftChanges,
        enveloped === true,
      )
    ).drafts,
  // Each changed name only, such as one account's notification choice, so no
  // whole copy erases another's (F02).
  "storage:mergeRecord": async (_event, key, changes) => {
    if (!isRecordChanges(changes)) throw new Error("Invalid record changes.");
    let value: Record<string, string> = {};
    await settings.update(
      settingKey(key),
      (current) => (value = applyRecordChanges(current, changes)),
    );
    return value;
  },
  "lan:snapshot": () => discoveredServers(),
  "deeplink:consume": () => {
    rendererReady = true;
    const url = pendingDeepLink;
    pendingDeepLink = null;
    return url;
  },
  // A notification clicked while the window is minimized, or closed to the
  // tray while hosting, brings the window back as well as opening its message.
  "window:reveal": () => {
    showMainWindow();
  },
  "window:rememberPlace": (_event, url, state) => {
    place.remember(url, state);
  },
  "window:takePlace": () => place.take(),
  "window:preparedClose": (event, id, saved) => {
    closePreparation.acknowledge(event.sender.id, id, saved);
  },
  "window:setTheme": async (_event, theme) => {
    if (!isWindowTheme(theme)) throw new Error("Not a theme.");
    windowTheme = theme;
    paintWindow();
    await ownSettings.set(WINDOW_THEME_KEY, theme);
  },
  "screen:sources": (_event, options) =>
    (options as { quick?: unknown } | undefined)?.quick === true
      ? screenSources.quick()
      : screenSources.full(),
  "screen:choose": async (_event, id, options) => {
    screenChoice.hold(
      await findSource(id, () =>
        desktopCapturer.getSources({
          types: ["screen", "window"],
          thumbnailSize: { width: 0, height: 0 },
        }),
      ),
      (options as { sound?: unknown } | undefined)?.sound === true && screenSound,
    );
  },
  "microphone:list": () => microphones.list(),
  "microphone:open": async (event, id) => {
    if (!isEndpointId(id)) throw new Error("Not a microphone.");
    const { port1, port2 } = new MessageChannelMain();
    const opened = await microphones.open(event.sender.id, id, port1);
    // The page's end of the samples, which it hands to its audio worklet.
    event.sender.postMessage(MICROPHONE_PORT_CHANNEL, { session: opened.session }, [port2]);
    return opened;
  },
  "microphone:close": (event, session) => {
    if (typeof session === "number") microphones.close(event.sender.id, session);
  },
  ...hosting.handlers,
  "updates:status": () => updates.status(),
  "updates:setAutomatic": (_event, on) => {
    if (typeof on !== "boolean") throw new Error("Not a choice.");
    return updates.setAutomatic(on);
  },
  "updates:check": () => updates.check(),
  "updates:restart": (_event, confirmed) => updates.restart(confirmed === true),
  "updates:takeRestartAsk": () => {
    const asked = pendingRestartAsk;
    pendingRestartAsk = false;
    return asked;
  },
  "updates:later": () => updates.later(),
  "updates:reportCall": (_event, on) => {
    updates.reportCall(on === true);
  },
  "window:questionShown": (_event, id) => windowQuestions.shown(id),
  "window:answerQuestion": (_event, id, index) => windowQuestions.answer(id, index),
  "callKeys:set": (_event, keys) => callKeys.set(keys, mainWindow?.isFocused() ?? false),
  "updates:openDownloadPage": async () => {
    await shell.openExternal(DOWNLOAD_PAGE);
  },
};

// Every request comes from the app's own window, its top frame, showing the
// app's page; anything else is refused before its work starts (REV-14).
for (const channel of CHANNELS)
  ipcMain.handle(
    channel,
    answering(
      () => mainWindow,
      trustedRenderer,
      handlers[channel] as Handlers<IpcMainInvokeEvent>[typeof channel],
    ),
  );

// ---------- the tray, and quitting ----------

function showMainWindow(): BrowserWindow | null {
  if (!app.isReady() || hosting.quitting()) return null;
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  const win = mainWindow!;
  if (win.isMinimized()) win.restore();
  if (!isTest) win.show();
  win.focus();
  return win;
}

/**
 * The window, shown and taking clicks, when its page can answer a question;
 * null when there is no page that answers (none yet, or one that went).
 */
function windowForQuestion(): BrowserWindow | null {
  const win = mainWindow;
  if (!app.isReady() || !win || win.isDestroyed() || !rendererReady) return null;
  if (appRecipients(win, trustedRenderer).length === 0) return null;
  if (win.isMinimized()) win.restore();
  win.setEnabled(true);
  if (!isTest) win.show();
  win.focus();
  return win;
}

const windowQuestions = new WindowQuestions({
  send: (asked) => {
    if (!windowForQuestion()) return false;
    push("window:ask", asked);
    return true;
  },
  withdraw: (id) => push("window:withdrawQuestion", id),
});

/**
 * Asks in the window's own dialog, and in a native box only when no page
 * can: before it has loaded, or after it stopped working. Resolves to the
 * index of the button chosen.
 */
async function askInWindow(
  question: WindowQuestion,
  native: { type: "question" | "warning" | "error"; title: string },
): Promise<number> {
  const answer = await windowQuestions.ask(question);
  if (answer !== null) return answer;
  const { response } = await dialog.showMessageBox({
    type: native.type,
    title: native.title,
    message: question.title,
    ...(question.detail ? { detail: question.detail } : {}),
    buttons: question.buttons.map((button) => button.label),
    defaultId: question.focus,
    cancelId: question.cancel,
  });
  return response;
}

/** Says something went wrong in the window's notices, or in a native box when no page can. */
async function noticeInWindow(message: string): Promise<void> {
  if (windowForQuestion()) {
    push("window:notice", message);
    return;
  }
  await dialog.showMessageBox({ type: "error", message });
}

async function confirmStopAndQuit(): Promise<boolean> {
  const choice = await askInWindow(
    {
      title: "Quit OwnBase and stop the hosted workspace?",
      detail:
        "Teammates lose their connection until you start hosting again. Messages and files stay on this computer.",
      buttons: [
        { label: "Cancel", tone: "quiet" },
        { label: "Stop hosting and quit", tone: "danger" },
      ],
      cancel: 0,
      focus: 0,
    },
    { type: "question", title: "Stop hosting and quit?" },
  );
  return choice === 1;
}

// The tray's label already says hosting stops, so it does not ask first.
async function stopFromTray(): Promise<void> {
  try {
    await hosting.stop();
  } catch {
    showMainWindow();
    await noticeInWindow(
      "OwnBase could not stop the workspace. Open Manage hosting and try again.",
    );
  }
}

function updateTray(): void {
  if (!tray || tray.isDestroyed()) return;
  const status = hosting.status();
  const label =
    status.phase === "starting"
      ? "Starting workspace…"
      : status.phase === "stopping"
        ? "Stopping workspace…"
        : status.running
          ? `Hosting ${status.workspaceName} · ${status.openToAll?.phase === "open" ? "public link open" : `port ${status.port}`}${
              status.connected !== undefined ? ` · ${status.connected} connected` : ""
            }`
          : "Not hosting";
  // Hosting can be running while part of starting with OwnBase failed, or
  // a scheduled backup keep failing; the tray is often all there is to see at
  // sign-in, so it says so too.
  const backups = backupTrayItems(hosting.backupAttention());
  const update = updates.status();
  const attention = status.launchError || backups.length ? " · needs attention" : "";
  tray.setToolTip(`OwnBase · ${label}${attention}`.slice(0, 127));
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: "Open OwnBase",
        click: () => {
          showMainWindow();
        },
      },
      ...(update.phase === "ready"
        ? [
            {
              label: "A new version is ready. Restart to update",
              enabled: !hosting.quitting(),
              click: () => {
                void restartFromTray().catch(() => {});
              },
            },
          ]
        : update.phase === "available"
          ? [
              {
                label: "A new version is available. Get it…",
                click: () => {
                  void shell.openExternal(DOWNLOAD_PAGE);
                },
              },
            ]
          : []),
      { label: label.replaceAll("&", "&&"), enabled: false },
      ...(status.launchError
        ? [
            {
              label:
                status.launchErrorPart === "public-address"
                  ? "See why the public link did not reopen…"
                  : "See why the workspace did not start…",
              click: () => {
                showMainWindow();
              },
            },
          ]
        : []),
      ...backups.map((item) => ({
        label: item.label,
        click: () => {
          if (item.action === "show") showMainWindow();
          // An explicit retry can bypass the automatic failure backoff.
          else void hosting.runDueBackups(true);
        },
      })),
      {
        label: "Stop hosting",
        enabled: status.phase === "running" && !hosting.quitting(),
        click: () => {
          void stopFromTray().catch(() => {});
        },
      },
      { type: "separator" },
      {
        label: status.phase === "stopped" ? "Quit OwnBase" : "Stop hosting and quit",
        enabled: !hosting.quitting() && status.phase !== "stopping",
        // The label already says hosting stops, so it does not ask again.
        click: () => quitOwnBase(true),
      },
    ]),
  );
}

/** An image in the tray folder (`extraResources`), or build/ in development. */
function trayImagePath(name: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, "tray", name)
    : join(import.meta.dirname, "../../build", name);
}

function createTray(): void {
  try {
    const iconPath = trayImagePath(process.platform === "win32" ? "icon.ico" : "icon.png");
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) throw new Error("Tray icon is missing.");
    tray = new Tray(
      process.platform === "win32" ? iconPath : icon.resize({ width: 18, height: 18 }),
    );
    tray.on("click", () => {
      showMainWindow();
    });
    tray.on("double-click", () => {
      showMainWindow();
    });
    updateTray();
    unread.reapply();
  } catch {
    tray?.destroy();
    tray = null;
    // A desktop without tray support keeps a hosted window in the taskbar.
  }
}

// ---------- window ----------

function createWindow(): void {
  // A new window starts where the app starts, not where a closed one was.
  place = new PlaceCheckpoint(trustedRenderer);
  // The deep and ink-dim colours of the page's theme (see windowTheme.ts): the
  // window shows this before the page paints, and the overlay sits on the
  // window's own surface, above the sidebar and the conversation card.
  const colours = windowColours(windowTheme, nativeTheme.shouldUseDarkColors);
  // Where it was last, if that is still on a screen (windowPlace.ts).
  const primary = screen.getPrimaryDisplay();
  const opening = placeToOpen(savedWindowPlace, [
    primary.workArea,
    ...screen
      .getAllDisplays()
      .filter((display) => display.id !== primary.id)
      .map((display) => display.workArea),
  ]);
  mainWindow = new BrowserWindow({
    // A window that opens maximized is shown once it is, not first at its smaller size.
    show: !isTest && !opening.maximized,
    ...opening.bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    backgroundColor: colours.background,
    // Windows and macOS take the app's icon from the app; a Linux window
    // shows this one in the taskbar and the window switcher.
    ...(process.platform === "linux" ? { icon: trayImagePath("icon.png") } : {}),
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: colours.background,
      symbolColor: colours.symbols,
      height: TITLE_BAR_HEIGHT,
    },
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: [capabilitiesArgument({ ...capabilities, readerLocale: pageLocale })],
    },
  });

  mainWindow.setMenuBarVisibility(false);
  const win = mainWindow;
  // A window made again, as after closing to the tray, has no overlay of its own.
  win.once("ready-to-show", () => unread.reapply());
  if (opening.maximized) {
    win.maximize();
    if (!isTest) win.show();
  }
  // Its size and place are kept as they change, once it has rested a moment,
  // and when it closes, so the next launch opens it where it was.
  let placeTimer: ReturnType<typeof setTimeout> | null = null;
  const savePlace = () => {
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = null;
    // Full screen is a passing state, and minimized keeps its last place.
    if (win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return;
    savedWindowPlace = placeToSave(win.getNormalBounds(), win.isMaximized());
    keepWindowSetting(WINDOW_PLACE_KEY, savedWindowPlace);
  };
  const savePlaceSoon = () => {
    if (placeTimer) clearTimeout(placeTimer);
    placeTimer = setTimeout(savePlace, 500);
  };
  for (const change of ["resize", "move", "maximize", "unmaximize"] as const)
    win.on(change as "resize", savePlaceSoon);
  saveWindowPlaceNow = savePlace;
  let closeAllowed = false;
  let windowCloseTask: Promise<void> | null = null;
  rendererReady = false;
  // A page that goes lets go of the microphones it opened.
  const contentsId = win.webContents.id;
  win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      rendererReady = false;
      microphones.closeOwner(contentsId);
      windowQuestions.windowGone();
      callKeys.set(null, win.isFocused());
    }
  });
  win.webContents.on("render-process-gone", () => {
    microphones.closeOwner(contentsId);
    windowQuestions.windowGone();
    callKeys.set(null, false);
  });
  // In front, the window hears the call keys itself; behind, they are held for it.
  win.on("focus", () => callKeys.focus());
  win.on("blur", () => callKeys.blur());
  win.on("close", (event) => {
    if (placeTimer) savePlace();
    if (quitReady || closeAllowed) return;
    if (hosting.quitting() || hosting.status().phase !== "stopped") {
      event.preventDefault();
      if (tray && !tray.isDestroyed()) win.hide();
      else win.minimize();
      return;
    }
    event.preventDefault();
    if (process.platform !== "darwin") {
      app.quit();
      return;
    }
    if (windowCloseTask) return;
    windowCloseTask = (async () => {
      if (await prepareLocalWrites(win, false)) {
        closeAllowed = true;
        win.close();
      }
    })().finally(() => {
      windowCloseTask = null;
      if (!win.isDestroyed()) win.setEnabled(true);
    });
    void windowCloseTask.catch(() => {});
  });
  win.on("closed", () => {
    if (placeTimer) clearTimeout(placeTimer);
    if (saveWindowPlaceNow === savePlace) saveWindowPlaceNow = null;
    microphones.closeOwner(contentsId);
    windowQuestions.windowGone();
    callKeys.set(null, false);
    if (mainWindow === win) {
      mainWindow = null;
      rendererReady = false;
    }
  });

  // Huddles need the microphone, screen share needs display capture, and
  // notifications need their own permission: refused, the renderer's
  // Notification reports "denied" and never shows. A huddle's stage goes full
  // screen; refused, its request never settles and the stage stays put.
  // Grant those to our own renderer; refuse everything else.
  const allowed = new Set(["media", "display-capture", "notifications", "fullscreen"]);
  // Electron asks where to save and then says nothing, so the window says
  // where it went and offers Show in folder.
  const windowSession = mainWindow.webContents.session;
  if (!followedSessions.has(windowSession)) {
    followedSessions.add(windowSession);
    windowSession.on("will-download", (_event, item) =>
      savedDownloads.track(item, (file) => push("file:saved", file)),
    );
  }
  mainWindow.webContents.session.setPermissionRequestHandler(
    (wc, permission, callback, details) => {
      callback(
        wc === mainWindow?.webContents &&
          details.isMainFrame &&
          trustedRenderer(details.requestingUrl) &&
          allowed.has(permission),
      );
    },
  );
  mainWindow.webContents.session.setPermissionCheckHandler((wc, permission, _origin, details) => {
    return (
      wc === mainWindow?.webContents &&
      trustedRenderer(details.requestingUrl ?? wc.getURL()) &&
      allowed.has(permission)
    );
  });
  // The window chose what to share in its own picker just before asking, so
  // no system picker is shown: the request shares that choice, or nothing.
  // Its sound goes only when the page asked for it and the picker allowed it.
  // On a Wayland desktop the system's picker opens when the screens are
  // asked for, and hands back only the one chosen there, or none.
  mainWindow.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    if (!request.frame || !trustedRenderer(request.frame.url)) return callback({});
    if (!systemPicker) return callback(screenChoice.take(request.audioRequested) ?? {});
    desktopCapturer.getSources({ types: ["screen", "window"] }).then(
      ([chosen]) => callback(chosen ? { video: chosen } : {}),
      () => callback({}),
    );
  });
  mainWindow.webContents.on("will-navigate", (event) => {
    event.preventDefault();
  });

  // Ctrl and =, - or 0, or Ctrl and the mouse wheel, zoom as in a browser
  // (zoomKeys.ts), and the zoom is kept for the next launch.
  const zoom = (step: ZoomStep) => {
    savedZoom = nextZoomLevel(win.webContents.getZoomLevel(), step);
    win.webContents.setZoomLevel(savedZoom);
    keepWindowSetting(ZOOM_KEY, savedZoom);
  };
  win.webContents.on("before-input-event", (event, input) => {
    const step = zoomStep(input, process.platform);
    if (!step) return;
    event.preventDefault();
    zoom(step);
  });
  win.webContents.on("zoom-changed", (_event, direction) => {
    const step = wheelZoomStep(direction);
    if (step) zoom(step);
  });
  win.webContents.on("did-finish-load", () => {
    if (!win.isDestroyed()) win.webContents.setZoomLevel(savedZoom);
  });

  // A right-click menu as in a browser: spelling, links, pictures, editing (contextMenu.ts).
  win.webContents.on("context-menu", (_event, params) => {
    const items = contextMenuItems(params, {
      replaceMisspelling: (word) => win.webContents.replaceMisspelling(word),
      addToDictionary: (word) => {
        win.webContents.session.addWordToSpellCheckerDictionary(word);
      },
      openLink: (url) => void shell.openExternal(url),
      copyText: (text) =>
        void clipboard.writeText(text).catch((error: unknown) => {
          void log.error("OwnBase: could not copy to the clipboard.", error);
        }),
      copyImageAt: (x, y) => win.webContents.copyImageAt(x, y),
    });
    if (items.length && !win.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: win });
  });

  // External links open in the OS browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // A page that dies or does not load is loaded again, a few times, then the
  // person is asked (REV-09). Hosting runs in this process and carries on
  // either way; what the page had saved comes back with it.
  const recovery = new RendererRecovery();
  const recover = async (what: string, fresh: boolean) => {
    if (win.isDestroyed() || hosting.quitting()) return;
    rendererReady = false;
    // A page that ran loads again where it was: the address it last reported,
    // and its history entry handed back (F08). One that never loaded starts
    // again from the app's own page, still given the place to return to.
    // Loading the address anew rather than reloading: a crashed page may have
    // nothing to reload.
    const where = place.recover() ?? win.webContents.getURL();
    const reopen = () =>
      fresh || !trustedRenderer(where)
        ? loadRenderer(win)
        : void win.loadURL(where).catch(() => {});
    if (recovery.failed() === "reload") {
      setTimeout(() => {
        if (!win.isDestroyed() && !hosting.quitting()) reopen();
      }, RENDERER_RECOVERY.reloadDelayMs);
      return;
    }
    const { response } = await dialog.showMessageBox(win, {
      type: "error",
      title: "OwnBase",
      message: "OwnBase's window stopped working several times.",
      detail: `${what} A workspace you host keeps running, and messages saved on this computer come back with the window. If it stops again at the same place, choose Open from the start.`,
      buttons: ["Try again", "Open from the start", "Quit OwnBase"],
      defaultId: 0,
      cancelId: 0,
    });
    if (win.isDestroyed()) return;
    if (response === 2) {
      app.quit();
      return;
    }
    recovery.reset();
    if (response === 1) {
      // A way out when the place itself is what stops the page.
      place.forget();
      loadRenderer(win);
      return;
    }
    // Trying again returns to the same place an automatic reload would.
    place.recover();
    reopen();
  };
  win.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    void log.error(`OwnBase: the window's page stopped (${details.reason}).`);
    void recover("The window crashed.", false);
  });
  win.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (!isRendererLoadFailure(code, isMainFrame)) return;
    void log.error(`OwnBase: the window could not load (${description}).`);
    void recover(`The window could not load (${description}).`, true);
  });

  loadRenderer(win);
}

/** Loads the app's own page into the window: the dev server's, or the built one. */
function loadRenderer(win: BrowserWindow): void {
  rendererReady = false;
  // A failure is reported through did-fail-load, which decides what to do.
  win.loadURL(rendererUrl).catch(() => {});
}

void app.whenReady().then(async () => {
  if (!primaryInstance || unsandboxed) return;
  // Asked of the system while the settings are read: whether it writes times
  // on the 24-hour clock, which Chromium does not follow.
  const hourCycle = systemHourCycle(
    process.platform,
    (command, args) =>
      new Promise((resolve, reject) =>
        execFile(command, args, { timeout: 3_000, windowsHide: true }, (error, stdout) =>
          error ? reject(error) : resolve(stdout),
        ),
      ),
  );
  // The installer gates ask which profile this process uses (F05).
  const gateReport = appEnv("RELEASE_GATE_REPORT");
  if (gateReport)
    void writeGateReport(
      gateReport,
      { userData: app.getPath("userData"), version: app.getVersion() },
      async () => {
        await settings.get("releaseGate", { strict: true });
        return true;
      },
    ).catch(() => {});
  await hosting.load();
  await updates.load();
  // Unreadable, the window follows the system until the page says its theme.
  const saved = await ownSettings.get(WINDOW_THEME_KEY);
  windowTheme = isWindowTheme(saved) ? saved : themeOfAppearance(await settings.get("appearance"));
  // Unreadable, the window opens at its usual size, centred.
  savedWindowPlace = await ownSettings.get(WINDOW_PLACE_KEY);
  savedZoom = savedZoomLevel(await ownSettings.get(ZOOM_KEY));
  pageLocale = readerLocale({
    appLocale: app.getLocale(),
    systemLocale: app.getSystemLocale(),
    hourCycle: await hourCycle,
  });
  // No Ctrl+W, Ctrl+R or developer tools in the installed app (appMenu.ts).
  if (app.isPackaged)
    Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(process.platform)));
  const initial = deepLinkFromArgv(process.argv);
  if (initial && !pendingDeepLink) pendingDeepLink = initial;
  createTray();
  hosting.followNetworkChanges((listener) => powerMonitor.on("resume", listener));
  // A scheduled backup that failed before the app last quit is said in the
  // tray from the start, not only once the window lists the workspaces.
  void hosting.list().then(updateTray, () => {});
  // Scheduled backups: once the app has settled, then every quarter hour.
  setTimeout(() => void hosting.runDueBackups(), 60_000).unref();
  setInterval(() => void hosting.runDueBackups(), 15 * 60_000).unref();
  // Opened by the OS at sign-in, with a workspace hosting and a tray to reach
  // it by, OwnBase stays out of the way, unless part of what it was asked
  // to do at sign-in did not happen: hosting on this network while the public
  // address failed to reopen is a failure nobody would otherwise see. Without
  // a sign-in the window opens, and hosting starts meanwhile: it enters
  // "starting" long before the window asks.
  // Electron keeps no login item on Linux; the argument says it there.
  const loginSettings =
    loginItem && !isTest && process.platform !== "linux" ? app.getLoginItemSettings() : {};
  if (openedAtLogin(process.platform, process.argv, loginSettings)) {
    await hosting.startForLaunch().catch(() => {});
    const hosted = hosting.status();
    if (!hosted.running || !tray || hosted.launchError) createWindow();
  } else {
    void hosting.startForLaunch().catch(() => {});
    createWindow();
  }
  void startDiscovery();
  // A first look once the app has settled, then a check every hour of whether
  // it is time to look again (updates.ts decides; it looks every four hours).
  if (updateMode !== "none") {
    setTimeout(() => void updates.tick(), 10_000).unref();
    setInterval(() => void updates.tick(), HOUR_MS).unref();
  }
  app.on("activate", () => {
    showMainWindow();
  });
});

app.on("window-all-closed", () => {
  // macOS keeps an app with no windows running either way; the dock reopens it.
  if (process.platform === "darwin") return;
  if (hosting.status().phase === "stopped") app.quit();
  // A server with nothing on screen and no tray to reach it by would be invisible.
  else if (!hosting.quitting() && !tray) showMainWindow();
});

app.on("will-quit", () => {
  unread.clear();
  callKeys.set(null, false);
  microphones.closeAll();
  hosting.cancelInstall();
});

app.on("before-quit", (event) => {
  if (quitReady || !primaryInstance) return;
  event.preventDefault();
  quitOwnBase(false);
});

/**
 * Stops hosting, saves local work and quits. `stopConfirmed` skips asking
 * first, for a choice that already said it stops hosting. `finish` quits once
 * all that is done: installing an update quits through its installer.
 */
function quitOwnBase(stopConfirmed: boolean, finish: () => void = () => app.quit()): void {
  if (quitTask) return;
  hosting.setQuitting(true);
  updateTray();
  quitTask = (async () => {
    if (!stopConfirmed && hosting.status().phase !== "stopped" && !(await confirmStopAndQuit())) {
      hosting.setQuitting(false);
      updateTray();
      return;
    }
    // Kept before the settings are saved for the last time.
    saveWindowPlaceNow?.();
    if (!(await prepareLocalWrites(mainWindow, true))) {
      hosting.setQuitting(false);
      updateTray();
      return;
    }
    await hosting.shutdown();
    quitReady = true;
    tray?.destroy();
    tray = null;
    bonjour?.destroy();
    finish();
  })()
    .catch(async () => {
      const choice = await askInWindow(
        {
          title: "Keep OwnBase open, or quit without waiting for the remaining work?",
          detail:
            "If you quit anyway, OwnBase closes at once and may lose changes it has not saved yet. Nothing already saved in the workspace is deleted.",
          buttons: [
            { label: "Keep open", tone: "quiet" },
            { label: "Quit anyway", tone: "danger" },
          ],
          cancel: 0,
          focus: 0,
        },
        { type: "error", title: "The workspace could not finish stopping" },
      );
      if (choice === 1) {
        tray?.destroy();
        // Only the user's explicit response to a failed shutdown may bypass draining.
        app.exit(1);
      } else {
        hosting.setQuitting(false);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
        showMainWindow();
        updateTray();
      }
    })
    .finally(() => {
      quitTask = null;
      if (!quitReady && hosting.quitting()) {
        hosting.setQuitting(false);
        showMainWindow();
        updateTray();
      }
      if (!quitReady && mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(true);
    });
  void quitTask.catch(() => {});
}
