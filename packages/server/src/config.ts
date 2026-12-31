/**
 * Checking what a host typed before the server acts on it.
 *
 * A bad setting should stop the server at the door with the flag named and the
 * value quoted, not surface later as a stack trace from inside Node, and not be
 * accepted and quietly mean something else. The worst of these is the second
 * kind: an address that is not an address is handed to every app as the place
 * to send its replies, and nothing fails until an app tries.
 */

import { relative, resolve } from "node:path";
import { isEmailAddress, type AccessPolicy, type MemberNotice } from "@ownbase/protocol";
import { TrustedProxies } from "./netTrust.js";

/** A setting that cannot be used, with a message meant for the person who set it. */
export class ConfigError extends Error {}

/**
 * OWNBASE_CLAIM_CODE (P7): the code that claims a workspace nobody owns yet,
 * for a host that sends the link to claim it, as OwnBase's hosting does. Only
 * from the environment, since anyone on the machine can read a command line.
 * Long and plain, so it carries in a link unchanged.
 */
export function parseClaimCode(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const code = raw.trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code))
    throw new ConfigError(
      "OWNBASE_CLAIM_CODE must be 16 to 64 letters, digits, hyphens or underscores",
    );
  return code;
}

/** A TCP port: a whole number from 0 (any free port) to 65535. */
export function parsePort(raw: string | number, flag = "--port"): number {
  const text = String(raw).trim();
  const port = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`${flag} needs a port number from 0 to 65535, not "${raw}"`);
  }
  return port;
}

/**
 * The address others reach this server on, as the base of URLs handed to apps.
 *
 * It must be http or https, since that is what an app will call. A path is
 * allowed, for a server published under one behind a proxy. Credentials, a
 * query or a fragment are not: each would be carried into every URL built from
 * it, and a password there would be handed to every app along with it.
 */
export function parsePublicUrl(raw: string, flag = "--public-url"): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `${flag} needs a full address such as https://chat.example.com, not "${raw}"`,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`${flag} must start with http:// or https://, not "${url.protocol}//"`);
  }
  if (url.username || url.password) {
    throw new ConfigError(`${flag} must not contain a username or password. Every app sees it`);
  }
  if (url.search || url.hash) {
    throw new ConfigError(`${flag} must not contain a query or a #fragment`);
  }
  return url.href.replace(/\/+$/, "");
}

/**
 * --trusted-proxies: the proxies, by address or range, whose X-Forwarded-For
 * names the caller. A list that cannot be read stops the server, since one
 * quietly trusted too widely lets anyone pick their own rate-limit allowance,
 * and one trusted too narrowly shares a single allowance among everyone.
 */
export function parseTrustedProxies(
  raw: string | readonly string[],
  flag = "--trusted-proxies",
): TrustedProxies {
  try {
    return TrustedProxies.parse(raw);
  } catch (error) {
    if (error instanceof RangeError) throw new ConfigError(`${flag} ${error.message}`);
    throw error;
  }
}

/** The shortest metrics token accepted, so a guessable one is refused at start (G15). */
const METRICS_TOKEN_MIN_LENGTH = 16;

/** --metrics-token (G15): the token `GET /metrics` asks for. */
export function parseMetricsToken(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || raw.length < METRICS_TOKEN_MIN_LENGTH || /\s/.test(raw))
    throw new ConfigError(
      `--metrics-token must be at least ${METRICS_TOKEN_MIN_LENGTH} characters without spaces`,
    );
  return raw;
}

/** What --log-level takes, from the fewest lines to the most. */
export const LOG_LEVELS = ["error", "warn", "info", "debug"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** --log-level: the least a log line must matter to be written. */
export function parseLogLevel(raw: string | undefined): LogLevel | undefined {
  if (raw === undefined) return undefined;
  const level = LOG_LEVELS.find((name) => name === raw.trim().toLowerCase());
  if (!level) throw new ConfigError(`--log-level must be one of ${LOG_LEVELS.join(", ")}`);
  return level;
}

/**
 * --push-contact: how push services reach whoever runs this server. RFC 8292
 * allows only a `mailto:` or `https:` address, and a push service may refuse
 * every notification signed with anything else.
 */
export function parsePushContact(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !usablePushContact(raw))
    throw new ConfigError("--push-contact must be a mailto: or https: address");
  return raw;
}

/**
 * `mailto:` with an @ that has something on each side, or `https://` and
 * more, with no spaces. Written without a regular expression: `\S+@\S+`
 * backtracks on a long run of `@`s.
 */
function usablePushContact(contact: string): boolean {
  if (/\s/.test(contact)) return false;
  if (contact.startsWith("https://")) return contact.length > "https://".length;
  // After "mailto:" and one character, before the last one.
  return contact.startsWith("mailto:") && contact.slice("mailto:".length + 1, -1).includes("@");
}

/** How the server sends email (G10), when its host gave it an SMTP account. */
export interface MailSettings {
  /** smtp://user:password@host:587, or smtps:// for TLS from the start. */
  smtpUrl: string;
  /** The sender, as `chat@example.com` or `Team chat <chat@example.com>`. */
  from: string;
}

/**
 * --smtp-url and --mail-from (G10). Neither is email off; one alone is a
 * mistake. No message here quotes the URL, which holds the SMTP password.
 */
export function parseMailSettings(raw: {
  smtpUrl: string | undefined;
  from: string | undefined;
}): MailSettings | undefined {
  const smtpUrl = raw.smtpUrl?.trim() || undefined;
  const from = raw.from?.trim() || undefined;
  if (!smtpUrl && !from) return undefined;
  if (!smtpUrl)
    throw new ConfigError(
      "--mail-from needs --smtp-url (or OWNBASE_SMTP_URL), the account to send through",
    );
  if (!from)
    throw new ConfigError(
      "--smtp-url needs --mail-from (or OWNBASE_MAIL_FROM), the address mail comes from",
    );
  let url: URL;
  try {
    url = new URL(smtpUrl);
  } catch {
    throw new ConfigError(
      "--smtp-url needs an address such as smtps://user:password@smtp.example.com:465. Characters such as @ or / in the password are written %40 and %2F",
    );
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:")
    throw new ConfigError("--smtp-url must start with smtp:// or smtps://");
  if (!url.hostname) throw new ConfigError("--smtp-url needs the mail server's host name");
  if (!isSender(from))
    throw new ConfigError(
      `--mail-from needs an address such as chat@example.com or "Team chat <chat@example.com>", not "${from}"`,
    );
  return { smtpUrl, from };
}

/** `chat@example.com`, or `Team chat <chat@example.com>`, on one line. */
function isSender(from: string): boolean {
  if (/[\r\n]/.test(from)) return false;
  const open = from.lastIndexOf("<");
  if (open === -1) return isEmailAddress(from);
  return from.endsWith(">") && isEmailAddress(from.slice(open + 1, -1));
}

/** The longest plan name: it sits inside a sentence. */
const PLAN_NAME_MAX = 40;

/**
 * --member-notice and its two companions (P5): how many members the plan
 * includes, the plan's name and where to choose a bigger one. A name or an
 * address means nothing without the number, so either alone is refused.
 */
export function parseMemberNotice(raw: {
  members: string | undefined;
  planName: string | undefined;
  upgradeUrl: string | undefined;
}): MemberNotice | undefined {
  if (raw.members === undefined) {
    if (raw.planName !== undefined || raw.upgradeUrl !== undefined)
      throw new ConfigError(
        "--plan-name and --upgrade-url need --member-notice, the number of members the plan includes",
      );
    return undefined;
  }
  const members = parseWholeNumber(raw.members, "--member-notice", 0);
  if (members < 1) throw new ConfigError("--member-notice must be at least 1");
  const notice: MemberNotice = { members };
  if (raw.planName !== undefined) {
    const name = raw.planName.trim();
    if (!name || name.length > PLAN_NAME_MAX || /[\p{Cc}\p{Cf}]/u.test(name))
      throw new ConfigError(
        `--plan-name needs the plan's name, such as Team, up to ${PLAN_NAME_MAX} characters, not "${raw.planName}"`,
      );
    notice.planName = name;
  }
  if (raw.upgradeUrl !== undefined) {
    let url: URL;
    try {
      url = new URL(raw.upgradeUrl);
    } catch {
      throw new ConfigError(
        `--upgrade-url needs a full address such as https://example.com/plans, not "${raw.upgradeUrl}"`,
      );
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw new ConfigError(
        `--upgrade-url must start with https:// or http://, not "${url.protocol}//"`,
      );
    if (url.username || url.password)
      throw new ConfigError("--upgrade-url must not contain a username or password");
    notice.upgradeUrl = url.href;
  }
  return notice;
}

/** Shorter than this, a passphrase can be guessed from a stolen backup however slow the key is. */
const BACKUP_PASSPHRASE_MIN = 12;

/**
 * The backup passphrase (H04): OWNBASE_BACKUP_PASSPHRASE, or the file that
 * --backup-passphrase-file names, never a command-line value, since anyone on
 * the machine can list those. A file's last line break is not part of it,
 * since an editor adds one; anything else is, spaces included. Undefined
 * when neither is set. No message here quotes the passphrase.
 */
export function parseBackupPassphrase(settings: {
  direct: string | undefined;
  file: string | undefined;
  readFile: (path: string) => string;
}): string | undefined {
  const { direct, file } = settings;
  if (direct !== undefined && file !== undefined)
    throw new ConfigError(
      "Set the backup passphrase one way, OWNBASE_BACKUP_PASSPHRASE or --backup-passphrase-file, not both",
    );
  let passphrase = direct;
  if (file !== undefined) {
    if (!file.trim()) throw new ConfigError("--backup-passphrase-file needs the path of a file");
    try {
      passphrase = settings.readFile(file).replace(/\r?\n$/, "");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new ConfigError(
        `OwnBase could not read the backup passphrase file ${file}${code ? ` (${code})` : ""}. Check the path and that this account may read it.`,
      );
    }
  }
  if (passphrase === undefined) return undefined;
  const where = file !== undefined ? `The file ${file}` : "OWNBASE_BACKUP_PASSPHRASE";
  if (passphrase.trim() === "")
    throw new ConfigError(
      `${where} gives an empty backup passphrase. Put the passphrase in it, or unset it to take backups without one.`,
    );
  if ([...passphrase].length < BACKUP_PASSPHRASE_MIN)
    throw new ConfigError(
      `The backup passphrase must be at least ${BACKUP_PASSPHRASE_MIN} characters. Several unrelated words are easy to keep and hard to guess.`,
    );
  return passphrase;
}

/**
 * An amount that may have a fraction, such as megabytes or hours, naming the
 * flag someone actually typed.
 */
export function parseNonNegativeNumber(
  raw: string | undefined,
  flag: string,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0)
    throw new ConfigError(`${flag} needs a non-negative number, not "${raw}"`);
  return value;
}

/** A count of whole units, such as days, where a fraction would be silently rounded. */
export function parseWholeNumber(raw: string | undefined, flag: string, fallback: number): number {
  if (raw === undefined) return fallback;
  const text = raw.trim();
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw new ConfigError(`${flag} needs a whole number of 0 or more, not "${raw}"`);
  }
  return Number(text);
}

/** The oldest Node the server is built for and tested on (package.json's engines). */
const OLDEST_NODE = 24;

/**
 * A warning for a Node older than the server is tested on, or undefined. It
 * may still start there, as Node 22 does with only SQLite's "experimental"
 * notice, but nothing checks that it then works.
 */
export function olderNodeWarning(version: string): string | undefined {
  const major = Number(/^v?(\d+)\./.exec(version)?.[1]);
  if (!Number.isInteger(major) || major >= OLDEST_NODE) return undefined;
  return `OwnBase needs Node ${OLDEST_NODE} or later, and this is Node ${version.replace(/^v/, "")}. It is not tested on this version: install Node ${OLDEST_NODE}.`;
}

/**
 * What to tell someone whose server would not start, for the failures a host
 * can do something about. Anything else is returned as its own message.
 */
export function describeStartupError(
  err: unknown,
  settings: { port?: number; host?: string; dataDir?: string },
): string {
  if (err instanceof ConfigError) return err.message;
  const folder = settings.dataDir ? unwritableFolder(err, settings.dataDir) : null;
  if (folder) return folder;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const port = settings.port ?? "that port";
  switch (code) {
    case "EADDRINUSE":
      return `Port ${port} is already in use, probably by another server. Choose another with --port, or stop the other one.`;
    case "EACCES":
      return `This account is not allowed to listen on port ${port}. Ports below 1024 usually need administrator rights. Choose a higher one with --port.`;
    case "ENOTFOUND":
    case "EADDRNOTAVAIL":
      return `Cannot listen on --host ${settings.host ?? ""} because this machine has no such address. Use 0.0.0.0 for every address, or 127.0.0.1 for this machine only.`;
    default:
      return err instanceof Error ? err.message : String(err);
  }
}

/** SQLite's codes for a file it cannot open, and one it may only read. */
const SQLITE_CANTOPEN = 14;
const SQLITE_READONLY = 8;

/**
 * Says which folder the server may not write and which account it runs as,
 * where SQLite alone says "unable to open database file" and a refused folder
 * would otherwise read as a refused port. Null for any other failure.
 */
function unwritableFolder(err: unknown, dataDir: string): string | null {
  const e = err as (NodeJS.ErrnoException & { errcode?: number }) | undefined;
  const sqlite = e?.code === "ERR_SQLITE_ERROR" && typeof e.errcode === "number";
  const refusedFile =
    (e?.code === "EACCES" || e?.code === "EPERM" || e?.code === "EROFS") &&
    typeof e.syscall === "string" &&
    e.syscall !== "listen" &&
    e.syscall !== "bind";
  const primary = sqlite ? e.errcode! & 0xff : null;
  if (!refusedFile && primary !== SQLITE_CANTOPEN && primary !== SQLITE_READONLY) return null;
  const dir = resolve(dataDir);
  const inside = (path: string) => !relative(dir, resolve(path)).startsWith("..");
  // A backup folder elsewhere is named for itself.
  const where = refusedFile && e.path && !inside(e.path) ? resolve(e.path) : dir;
  const uid = process.getuid?.();
  const gid = process.getgid?.();
  const who = uid === undefined ? "" : `, running as uid ${uid}, gid ${gid}`;
  const fix =
    uid === undefined
      ? "Give the account running the server write access"
      : `Give that account write access (sudo chown -R ${uid}:${gid} ${where})`;
  return `Cannot write to ${where}${who}. ${fix}, or choose another folder with --data. (${e!.message})`;
}

/**
 * What a start was asked for and did not do, a line for each. A workspace
 * with an owner keeps its own name and its own rule for who may join, which
 * its owner and admins change in Workspace settings, so a flag that disagrees
 * is not applied. Said every start, so a flag left in a service file does not
 * look as if it still decides. Nothing when the flags agree or were not given.
 */
export function keptSettingsNotes(start: {
  name?: string;
  accessPolicy?: AccessPolicy;
  inviteOnly?: boolean;
  /** What the workspace holds now that it has started. */
  kept: { name: string; accessPolicy: AccessPolicy };
}): string[] {
  const notes: string[] = [];
  if (start.name && start.name !== start.kept.name)
    notes.push(
      `This workspace keeps its own name, "${start.kept.name}", not --name "${start.name}". Owners and admins rename it in Workspace settings.`,
    );
  const asked = start.accessPolicy ?? (start.inviteOnly ? "invite_only" : undefined);
  if (asked && asked !== start.kept.accessPolicy)
    notes.push(
      `This workspace keeps its own rule for who may join, ${start.kept.accessPolicy}, not ${
        start.accessPolicy ? `--access-policy ${start.accessPolicy}` : "--invite-only"
      }. Owners and admins change it in Workspace settings.`,
    );
  return notes;
}
