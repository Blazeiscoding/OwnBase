import { verify, type KeyObject } from "node:crypto";
import type { AppUpdater } from "electron-updater";
import { appendLog } from "./appLog.js";
import { UPDATE_KEYS } from "./updateKey.js";
import { isOffered, type InstallFeed } from "./updates.js";

/**
 * Where the app takes new versions from: the Release workflow's copy of each
 * release on Cloudflare R2, never GitHub, whose downloads crawled at ~480 KB/s
 * in India. electron-builder.yml's `publish` names it too.
 */
export const DOWNLOADS = "https://dl.ownbase.site";
/**
 * Names the newest release on R2. The Release workflow writes it only after
 * that release's files are all there, so a version it names can be downloaded.
 */
export const LATEST = `${DOWNLOADS}/latest.json`;
/**
 * latest.json's Ed25519 signature, in base64, by a key in updateKey.ts. The
 * Release workflow's `feed` job writes it, and publish uploads it just before
 * latest.json. Each is cached for a minute, so a look in the minute a release
 * goes out can read one new and one old: that look refuses, and the next one
 * takes the release.
 */
export const LATEST_SIG = `${LATEST}.sig`;

/**
 * Writes a line to the update log, which says which version updated to
 * which, and why one could not. Never throws: a log is not worth failing for.
 * It is cut back past the same size as the app's log (`appLog.ts`): it is for
 * the latest few updates.
 */
export function updateLog(path: string): (message: string, error?: unknown) => void {
  const write = appendLog(path);
  return (message, error) => {
    const detail = error instanceof Error ? ` ${error.message}` : error ? ` ${String(error)}` : "";
    void write(`${message}${detail}`);
  };
}

/** A release as latest.json names it, checked. */
export interface R2Release {
  tag: string;
  version: string;
  /** The folder holding its files, ending in a slash. */
  base: string;
  /**
   * Each file by name, as GitHub names it too, with its SHA-512 in base64
   * when latest.json is signed.
   */
  files: Record<string, { url: string; size: number; sha512?: string }>;
  /** Whether latest.json's signature checked, so its SHA-512s pin the files. */
  signed: boolean;
}

const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const SHA512 = /^[A-Za-z0-9+/]{86}==$/;

/**
 * latest.json's text, parsed (null when it is not JSON), once its signature
 * checks with one of `keys`; an error when it does not, and no fallback to
 * taking it unsigned. Stage 1 of two: when there is no signature, or this
 * build has no key yet (updateKey.ts), it is taken unsigned, as before
 * signing existed, so releases from before the feed was signed still update.
 * Stage 2, once every release on R2 is signed, refuses a missing signature
 * too: there, `sig === null` with keys throws like a signature that fails.
 */
function verifyLatest(
  bodyText: string,
  sig: string | null,
  keys: readonly KeyObject[] = UPDATE_KEYS,
): { body: unknown; signed: boolean } {
  let body: unknown = null;
  try {
    body = JSON.parse(bodyText);
  } catch {}
  if (keys.length === 0 || sig === null) return { body, signed: false };
  const data = Buffer.from(bodyText, "utf8");
  const signature = Buffer.from(sig.trim(), "base64");
  const checks = (key: KeyObject) => {
    try {
      return verify(null, data, key, signature);
    } catch {
      return false;
    }
  };
  if (!keys.some(checks))
    throw new Error(`${LATEST_SIG} does not match ${LATEST} with OwnBase's update key.`);
  return { body, signed: true };
}

/**
 * latest.json, checked, or an error saying what is wrong with it. It comes
 * from the network, so its tag must look like a version and every file must
 * be in that tag's folder on dl.ownbase.site, over HTTPS. A signed one must
 * give every file's SHA-512, which is what the signature vouches for.
 */
export function readLatest(body: unknown, signed = false): R2Release {
  const latest = body as { tag?: unknown; files?: unknown } | null;
  if (typeof latest?.tag !== "string" || !TAG.test(latest.tag))
    throw new Error(`${LATEST} names no version.`);
  const { tag } = latest;
  const base = `${DOWNLOADS}/${tag}/`;
  if (typeof latest.files !== "object" || latest.files === null)
    throw new Error(`${LATEST} lists no files for ${tag}.`);
  const files: R2Release["files"] = {};
  for (const [name, file] of Object.entries(latest.files as Record<string, unknown>)) {
    const { url, size, sha512 } = (file ?? {}) as {
      url?: unknown;
      size?: unknown;
      sha512?: unknown;
    };
    let href = "";
    try {
      href = typeof url === "string" ? new URL(url).href : "";
    } catch {}
    // URL resolves "..", so a file outside the tag's folder does not start with it.
    if (!href.startsWith(base)) throw new Error(`${LATEST} lists ${name} outside ${base}.`);
    if (typeof size !== "number") throw new Error(`${LATEST} gives no size for ${name}.`);
    if (!signed) {
      files[name] = { url: href, size };
      continue;
    }
    if (typeof sha512 !== "string" || !SHA512.test(sha512))
      throw new Error(`${LATEST} gives no SHA-512 for ${name}.`);
    files[name] = { url: href, size, sha512 };
  }
  return { tag, version: tag.slice(1), base, files, signed };
}

/**
 * latest.json.sig's text, or null when R2 has none (a release from before
 * the feed was signed). Never asked for while this build has no key.
 */
async function signatureOnR2(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
): Promise<string | null> {
  const response = await fetcher(LATEST_SIG, {
    headers: { Accept: "text/plain" },
    redirect: "error",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${LATEST_SIG} answered ${response.status}.`);
  return response.text();
}

/**
 * The release latest.json names, and latest.json itself. An error when R2
 * cannot be reached, latest.json is wrong or its signature does not check:
 * then there is no update this time, and the caller logs why. Nothing falls
 * back to GitHub, or to an unsigned feed once one is signed.
 */
async function newestOnR2(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  keys: readonly KeyObject[],
): Promise<{ release: R2Release; body: unknown }> {
  const response = await fetcher(LATEST, {
    headers: { Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error(`${LATEST} answered ${response.status}.`);
  const text = await response.text();
  const sig = keys.length > 0 ? await signatureOnR2(fetcher) : null;
  const { body, signed } = verifyLatest(text, sig, keys);
  return { release: readLatest(body, signed), body };
}

/** The release latest.json names, when this copy may take it, or null. */
export async function newerOnR2(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  current: string,
  keys: readonly KeyObject[] = UPDATE_KEYS,
): Promise<R2Release | null> {
  const { release } = await newestOnR2(fetcher, keys);
  return isOffered(release.version, current) ? release : null;
}

/**
 * The version of the newest Mac build: the release's own, or the one it
 * carries under `mac` when GitHub had no Mac to build it on. Read only for
 * the Mac app, so a mistake there never keeps the others from updating.
 */
function newestMacVersion(release: R2Release, body: unknown): string {
  if (Object.keys(release.files).some((name) => name.endsWith("-universal.dmg")))
    return release.version;
  const tag = (body as { mac?: { tag?: unknown } | null }).mac?.tag;
  if (typeof tag !== "string" || !TAG.test(tag)) throw new Error(`${LATEST} names no Mac build.`);
  return tag.slice(1);
}

/** What updaterFeed uses of electron-updater's NsisUpdater or AppImageUpdater. */
export type Updater = Pick<
  AppUpdater,
  | "autoDownload"
  | "autoInstallOnAppQuit"
  | "logger"
  | "setFeedURL"
  | "checkForUpdates"
  | "downloadUpdate"
  | "on"
  | "off"
  | "quitAndInstall"
>;

/** electron-updater, loaded on the first look rather than at start. */
async function electronUpdater(): Promise<typeof import("electron-updater")> {
  const module = await import("electron-updater");
  // A CommonJS package: its exports are the default export here.
  return ((module as { default?: unknown }).default ?? module) as typeof import("electron-updater");
}

/** The Windows installer's updater, which reads latest.yml. */
export async function nsisUpdater(): Promise<Updater> {
  const updater = new (await electronUpdater()).NsisUpdater();
  // There is no web installer, only the full one.
  updater.disableWebInstaller = true;
  return updater;
}

/**
 * The AppImage's updater, which reads latest-linux.yml and writes the new
 * version over the file named by $APPIMAGE, the one the person opened.
 */
export async function appImageUpdater(): Promise<Updater> {
  return new (await electronUpdater()).AppImageUpdater();
}

/** The feed file electron-builder writes beside each kind of package. */
export const FEED_FILE = { nsis: "latest.yml", appImage: "latest-linux.yml" } as const;

/**
 * The updater of a package that can replace itself, the Windows installer or
 * the AppImage: electron-updater, pointed at the folder on R2 of the release
 * latest.json names, and only once that release is newer than this copy. It
 * reads the feed file electron-builder wrote beside the package (latest.yml,
 * or latest-linux.yml) and a block map for a smaller download, beside the
 * installer or inside the AppImage. Neither is code signed, so what it
 * downloads is checked against the SHA-512 in that feed, fetched over HTTPS
 * from dl.ownbase.site. When latest.json is signed, that feed's SHA-512 of
 * every file must be the signed one before anything is downloaded, so the
 * signature covers the installer too.
 */
export function updaterFeed(
  log: (message: string, error?: unknown) => void,
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  current: string,
  makeUpdater: () => Promise<Updater> = nsisUpdater,
  feedFile: string = FEED_FILE.nsis,
  keys: readonly KeyObject[] = UPDATE_KEYS,
): InstallFeed & { quitAndInstall: () => void } {
  let installOnQuit = true;
  let loaded: Promise<Updater> | null = null;
  let updater: Updater | null = null;
  const load = () =>
    (loaded ??= makeUpdater().then((made) => {
      made.autoDownload = false;
      made.autoInstallOnAppQuit = installOnQuit;
      made.logger = {
        info: (message: unknown) => log(`updater: ${String(message)}`),
        warn: (message: unknown) => log(`updater warning: ${String(message)}`),
        error: (message: unknown) => log(`updater error: ${String(message)}`),
        debug: () => {},
      };
      updater = made;
      return made;
    }));
  return {
    check: async () => {
      const release = await newerOnR2(fetcher, current, keys);
      if (!release) return null;
      const made = await load();
      made.setFeedURL({ provider: "generic", url: release.base });
      const result = await made.checkForUpdates();
      const info = result?.updateInfo;
      if (!result?.isUpdateAvailable || info?.version !== release.version)
        throw new Error(`${release.base}${feedFile} is for ${info?.version ?? "nothing"}.`);
      // With no files electron-updater would take the feed's `path`, which the
      // loop below never sees.
      if (release.signed && info.files.length === 0)
        throw new Error(`${release.base}${feedFile} lists no files.`);
      // Plain names of files latest.json lists, so the download stays in that
      // folder. downloadUpdate checks the download against this same sha512.
      for (const { url, sha512 } of info.files) {
        if (!/^[\w.-]+$/.test(url) || !Object.hasOwn(release.files, url))
          throw new Error(`${release.base}${feedFile} names ${url}, which is not there.`);
        if (release.signed && sha512 !== release.files[url]!.sha512)
          throw new Error(
            `${release.base}${feedFile} gives ${url} another SHA-512 than the signed ${LATEST}.`,
          );
      }
      return release.version;
    },
    download: async (progress) => {
      const made = await load();
      const heard = (info: { percent: number }) => progress(info.percent);
      made.on("download-progress", heard);
      try {
        await made.downloadUpdate();
      } finally {
        made.off("download-progress", heard);
      }
    },
    installOnQuit: (on) => {
      installOnQuit = on;
      if (updater) updater.autoInstallOnAppQuit = on;
    },
    // Silent, as the one-click installer is, and opening the new version
    // after; the AppImage has nothing to show either way.
    quitAndInstall: () => updater?.quitAndInstall(true, true),
  };
}

/**
 * The newest version there is for `platform`, when newer than `current`. For
 * the Mac app, which cannot replace itself until it has a real signature, and
 * the .deb, which only the system's package tools may replace, so each only
 * says one is out and links to the website, whose download is the same R2
 * copy. A release can go out before its Mac build; a Mac is not told of it.
 */
export async function latestOnR2(
  fetcher: (url: string, init: RequestInit) => Promise<Response>,
  current: string,
  platform: NodeJS.Platform,
  keys: readonly KeyObject[] = UPDATE_KEYS,
): Promise<string | null> {
  const { release, body } = await newestOnR2(fetcher, keys);
  const version = platform === "darwin" ? newestMacVersion(release, body) : release.version;
  return isOffered(version, current) ? version : null;
}
