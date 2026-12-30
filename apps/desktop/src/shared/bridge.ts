/**
 * Every call the window makes to the main process, and every event the main
 * process pushes to it: the one place each is named and typed. The main
 * process registers a handler for each call from here, the preload exposes
 * them all through one generic `invoke` and `on`, and the window's platform
 * is typed from the same declarations.
 */
import type {
  AskedQuestion,
  DesktopCapabilities,
  DesktopFailure,
  DesktopHosting,
  DesktopUpdates,
  DiscoveredServer,
  HostingStatus,
  SavedDownload,
  ShareableSource,
  SystemMicrophones,
  UpdateStatus,
} from "@ownbase/protocol/desktop";
import type { CallKeyAction, HeldCallKeys } from "@ownbase/client-core/callKeys";
import type { DraftChanges } from "@ownbase/client-core/drafts";
import type { OutboxChanges, StoredOutbox } from "@ownbase/client-core/outbox";
import type { RecordChanges } from "@ownbase/client-core/records";

/** The themes the window's own frame can be painted in. */
export type WindowTheme = "system" | "dark" | "light";

/** A microphone the main process opened, as the window is told of it. */
export interface OpenedMicrophone {
  session: number;
  sampleRate: number;
  name: string;
}

/** Each call of `T` as the channel `<prefix>:<its path>`, answering what the call resolves to. */
type ChannelsOf<T, Prefix extends string> = {
  [K in keyof T & string]: T[K] extends (...args: infer A) => Promise<infer R>
    ? { [C in `${Prefix}:${K}`]: (...args: A) => R }
    : ChannelsOf<T[K], `${Prefix}:${K}`>;
}[keyof T & string];

type Merged<U> = (U extends unknown ? (each: U) => void : never) extends (all: infer M) => void
  ? M
  : never;

/** The hosting calls, declared once in protocol's `DesktopHosting`. */
type HostingCalls = Merged<ChannelsOf<DesktopHosting, "hosting">>;

/** The update calls, declared once in protocol's `DesktopUpdates`. */
type UpdateCalls = Merged<ChannelsOf<DesktopUpdates, "updates">>;

interface Calls extends HostingCalls, UpdateCalls {
  "file:download": (url: string) => void;
  /** Lets a video play from an address a workspace gave for it; answers what to play. */
  "video:allow": (url: string) => string;
  /** What waits, for the taskbar button, the dock and the tray (J16). */
  "unread:set": (badge: { count: number; dot: boolean }) => void;
  /** The last lines of ownbase.log, for Diagnostics. */
  "diagnostics:logTail": () => string[];
  "file:showInFolder": (id: number) => void;
  "storage:get": (key: string, options?: { strict?: boolean }) => unknown;
  "storage:set": (key: string, value: unknown) => void;
  "storage:initialize": (key: string, value: unknown) => unknown;
  "storage:trustAddress": (key: string, address: string) => string[] | null;
  "storage:mergeOutbox": (key: string, changes: OutboxChanges, enveloped: boolean) => StoredOutbox;
  "storage:mergeDrafts": (
    key: string,
    changes: DraftChanges,
    enveloped: boolean,
  ) => Record<string, string>;
  "storage:mergeRecord": (key: string, changes: RecordChanges) => Record<string, string>;
  "lan:snapshot": () => DiscoveredServer[];
  "deeplink:consume": () => string | null;
  "window:reveal": () => void;
  "window:rememberPlace": (url: string, state: unknown) => void;
  "window:takePlace": () => unknown;
  "window:preparedClose": (id: number, saved: boolean) => void;
  "window:setTheme": (theme: WindowTheme) => void;
  "screen:sources": (options?: { quick?: boolean }) => ShareableSource[] | null;
  "screen:choose": (id: string, options?: { sound?: boolean }) => void;
  "microphone:list": () => SystemMicrophones;
  "microphone:open": (id: string) => OpenedMicrophone;
  "microphone:close": (session: number) => void;
  "window:questionShown": (id: number) => void;
  "window:answerQuestion": (id: number, index: number) => void;
  /**
   * Holds the call keys for while another app is in front, or lets them go
   * with null (K16); answers the ones another app holds.
   */
  "callKeys:set": (keys: HeldCallKeys | null) => CallKeyAction[];
}

export interface Events {
  "lan:servers": DiscoveredServer[];
  "hosting:changed": HostingStatus;
  deeplink: string;
  /** A download finished saving, for the window to say where it went. */
  "file:saved": SavedDownload;
  "window:prepareClose": number;
  "updates:changed": UpdateStatus;
  /** A question for the window's own dialog, in place of a native box. */
  "window:ask": AskedQuestion;
  /** A question taken back: answered in a native box after all. */
  "window:withdrawQuestion": number;
  /** Something that went wrong away from the window, for it to say. */
  "window:notice": string;
  /** The tray's "Restart to update", for the window to ask or explain. */
  "updates:restartAsked": null;
  /** A call key pressed while another app was in front. */
  "callKeys:pressed": CallKeyAction;
  /** The call keys another app holds, whenever that changes. */
  "callKeys:taken": CallKeyAction[];
}

export type Channel = keyof Calls;
export type EventName = keyof Events;
export type Args<C extends Channel> = Parameters<Calls[C]>;
export type Result<C extends Channel> = ReturnType<Calls[C]>;

/** How every call is answered: what it resolves to, or why it failed. */
export type Reply<C extends Channel> =
  | { ok: true; value: Result<C> }
  | { ok: false; error: DesktopFailure };

/** What the preload puts on `window.ownbase`. */
export interface OwnBaseBridge {
  invoke<C extends Channel>(channel: C, ...args: Args<C>): Promise<Reply<C>>;
  on<E extends EventName>(event: E, listener: (payload: Events[E]) => void): () => void;
  capabilities: DesktopCapabilities;
}

/**
 * Every call, listed so the preload can refuse anything else and typed so
 * none is left out or made up, with whether it is answered while OwnBase
 * quits. Then nothing new may start, so a hosting call is answered only if
 * it reads or stops; every other call is answered as usual.
 */
const CALL_LIST = {
  "file:download": true,
  "video:allow": true,
  "unread:set": true,
  "diagnostics:logTail": true,
  "file:showInFolder": true,
  "storage:get": true,
  "storage:set": true,
  "storage:initialize": true,
  "storage:trustAddress": true,
  "storage:mergeOutbox": true,
  "storage:mergeDrafts": true,
  "storage:mergeRecord": true,
  "lan:snapshot": true,
  "deeplink:consume": true,
  "window:reveal": true,
  "window:rememberPlace": true,
  "window:takePlace": true,
  "window:preparedClose": true,
  "window:setTheme": true,
  "screen:sources": true,
  "screen:choose": true,
  "microphone:list": true,
  "microphone:open": true,
  "microphone:close": true,
  "hosting:status": true,
  "hosting:start": false,
  "hosting:stop": true,
  "hosting:openToAll": false,
  "hosting:endOpenToAll": true,
  "hosting:setAccessPolicy": false,
  "hosting:setPublicAddress": false,
  "hosting:installCloudflared": false,
  "hosting:lastHosted": true,
  "hosting:list": true,
  "hosting:backup": false,
  "hosting:forget": false,
  "hosting:rename": false,
  "hosting:openFolder": false,
  "hosting:icon": true,
  "hosting:setStartOnLaunch": false,
  "hosting:setReopenPublicOnLaunch": false,
  "hosting:dismissLaunchError": true,
  "hosting:setPort": false,
  "hosting:setAutoBackup": false,
  "hosting:retryBackups": false,
  "hosting:restore": false,
  "hosting:backups": true,
  "hosting:restoreOver": false,
  "hosting:relay:get": true,
  "hosting:relay:set": false,
  "hosting:relay:test": false,
  "hosting:openAtLogin:get": true,
  "hosting:openAtLogin:set": false,
  "updates:status": true,
  "updates:setAutomatic": true,
  "updates:check": false,
  "updates:restart": false,
  "updates:takeRestartAsk": true,
  "updates:later": true,
  "updates:reportCall": true,
  "updates:openDownloadPage": true,
  "window:questionShown": true,
  "window:answerQuestion": true,
  "callKeys:set": true,
} satisfies Record<Channel, boolean>;

const EVENT_LIST = {
  "lan:servers": true,
  "hosting:changed": true,
  deeplink: true,
  "file:saved": true,
  "window:prepareClose": true,
  "updates:changed": true,
  "updates:restartAsked": true,
  "window:ask": true,
  "window:withdrawQuestion": true,
  "window:notice": true,
  "callKeys:pressed": true,
  "callKeys:taken": true,
} satisfies Record<EventName, true>;

export const CHANNELS = Object.keys(CALL_LIST) as Channel[];

export function answeredWhileQuitting(channel: Channel): boolean {
  return CALL_LIST[channel];
}
export const EVENTS = Object.keys(EVENT_LIST) as EventName[];

/** The channel the main process sends an opened microphone's port to the preload on. */
export const MICROPHONE_PORT_CHANNEL = "microphone:port";

/**
 * A port cannot cross Electron's context bridge, so the preload posts each
 * microphone's port to the page's own window as a message of this type.
 */
export const MICROPHONE_PORT = "ownbase:microphone-port";

/** How the main process hands the window its capabilities: an argument the preload reads. */
const CAPABILITIES_ARG = "--ownbase-capabilities=";

export function capabilitiesArgument(capabilities: DesktopCapabilities): string {
  return CAPABILITIES_ARG + JSON.stringify(capabilities);
}

/** The capabilities in a window's arguments; none where they cannot be read. */
export function readCapabilities(argv: readonly string[]): DesktopCapabilities {
  const none: DesktopCapabilities = {
    readerLocale: null,
    screenSound: false,
    systemScreenPicker: false,
    systemMicrophone: false,
    openAtLogin: false,
    updates: "none",
  };
  const arg = argv.find((value) => value.startsWith(CAPABILITIES_ARG));
  if (!arg) return none;
  try {
    const read = JSON.parse(arg.slice(CAPABILITIES_ARG.length)) as Record<string, unknown>;
    return {
      readerLocale: typeof read.readerLocale === "string" ? read.readerLocale : null,
      screenSound: read.screenSound === true,
      systemScreenPicker: read.systemScreenPicker === true,
      systemMicrophone: read.systemMicrophone === true,
      openAtLogin: read.openAtLogin === true,
      updates: read.updates === "install" || read.updates === "notify" ? read.updates : "none",
    };
  } catch {
    return none;
  }
}
