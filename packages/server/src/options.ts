import type { MissedMailTiming } from "./email/missed.js";
import type { AccessPolicy, MemberNotice } from "@ownbase/protocol";
import type { BackupManifest } from "./backups/backup.js";
import type { ScheduledBackups } from "./backups/backupSchedule.js";
import type { BackupEncryption } from "./backups/encryption.js";
import type { LogLevel, MailSettings } from "./config.js";
import type { HttpTimeouts } from "./core/http.js";
import type { ServerExtension } from "./extensions.js";
import type { Limits } from "./limits.js";
import type { FetchedPreview } from "./linkPreview.js";
import type { ServerRelay } from "./huddles/relay.js";
import type { PushLimits } from "./push/sender.js";
import type { ReleaseCheckOptions } from "./releaseCheck.js";

/** How a workspace server is started: by the command line, the desktop app or a test. */
export interface ServerOptions {
  /** Directory holding workspace.db and uploads. Use ":memory:" for tests. */
  dataDir: string;
  port?: number;
  host?: string;
  /**
   * The name of a workspace nobody owns yet. Once it has an owner the name is
   * the workspace's own, changed by its owner and admins, and this is ignored.
   */
  workspaceName?: string;
  /**
   * Who may join a workspace nobody owns yet. Once it has an owner, who may join is the workspace's own
   * choice, made by its owner and admins in Workspace settings, and a start
   * never puts back an older one over it.
   */
  accessPolicy?: AccessPolicy;
  /** Advertise on the LAN via mDNS. Default true. */
  mdns?: boolean;
  /**
   * Whether to look once a day for a newer OwnBase release, and tell the
   * owner and admins in the app when there is one (`releaseCheck.ts`). On by
   * default for a server the Release workflow built, so a host hears about
   * security fixes; a build from source never looks. `false` turns it off.
   * The object form is for tests, which give the running version and the
   * feed's answer instead of the network.
   */
  releaseCheck?: boolean | ReleaseCheckOptions;
  /** Directory with the built web client; served at / so browsers can join too. */
  webDistPath?: string;
  /** Max upload size in bytes. Default 100 MB. */
  maxFileSize?: number;
  /** Attachment storage cap in bytes, including pending uploads. Zero/omitted is unlimited. */
  maxStorageBytes?: number;
  /**
   * Free space kept on the disk that holds the workspace: an upload that would
   * leave less is refused, so the database always has room. Omitted keeps
   * 1 GiB or 2% of the disk, whichever is more; zero turns it off.
   */
  minFreeDiskBytes?: number;
  /**
   * How long an upload may sit unattached before it counts as abandoned.
   * Default 24 hours. Must outlast the gap between choosing a file and sending
   * it, including a client that is offline in between.
   */
  abandonedUploadTtlMs?: number;
  /**
   * The address others reach this server on, e.g. "https://chat.team.dev".
   * Used to build the `response_url` handed to slash commands. Set it when a
   * reverse proxy sits in front; otherwise the request's own Host is used.
   */
  publicUrl?: string;
  /**
   * Whether a reverse proxy in front of this server sets the `X-Forwarded-*`
   * headers. Off by default: those headers are worth believing only when
   * something trustworthy writes them, and worthless when anyone can.
   */
  trustProxy?: boolean;
  /**
   * The proxies, by address or CIDR range, whose `X-Forwarded-For` is
   * believed, such as "172.16.0.0/12" for Caddy in another container on
   * Docker's network, or the names "private" and "loopback". Implies
   * `trustProxy`, and takes the place of its rule that only a proxy on this
   * machine is believed. The caller is the rightmost forwarded address that is
   * not itself one of these, so what a caller sends cannot name someone else.
   */
  trustedProxies?: string | readonly string[];
  /**
   * Lets slash commands and event subscriptions call private addresses
   * (192.168.x, 10.x, localhost…). Off by default: the server can reach the
   * host's whole LAN, and an admin-typed URL should not become a probe of it.
   * Turn it on deliberately when the bot really does run on the same network.
   * It covers addresses an admin configures, never ones a member or guest
   * picks: link previews and push addresses stay public whatever it says.
   */
  allowPrivateHooks?: boolean;
  /**
   * Refuses private addresses (192.168.x, 10.x, localhost…) for the addresses
   * an owner or admin sets up for themselves as well: the workspace's AI model
   * and its single sign-on provider, which otherwise may be on this machine
   * or the local network, as a model run with Ollama usually is. For a host
   * that runs other people's workspaces, where this machine and its network
   * are the host's and not theirs. Off by default.
   */
  refusePrivateAddresses?: boolean;
  /**
   * Request logging. A stream can be given instead of `true` to send the log
   * somewhere other than stdout, which is also how a test reads back what was
   * actually written.
   */
  logger?: boolean | { stream: NodeJS.WritableStream };
  /**
   * The least a log line must matter to be written: "error", "warn", "info"
   * (the default, with a line for each request) or "debug" (health checks and
   * scrapes too). "warn" leaves out the request lines.
   */
  logLevel?: LogLevel;
  /** Private deployments default to LAN-only media with no external ICE service. */
  iceServers?: { urls: string | string[]; username?: string; credential?: string }[];
  /**
   * A TURN relay for calls between networks that will not connect directly,
   * given to calls after `iceServers`. A Cloudflare relay's password is asked
   * for when calls need one; its API token never leaves this server. A shared
   * secret signs each member a password of their own, and never leaves it either.
   */
  relay?: ServerRelay | null;
  /**
   * How much one caller may do. `false` turns rationing off, which is
   * reasonable on a LAN where everyone is already trusted and unreasonable
   * anywhere reachable from outside it.
   */
  rateLimits?: Partial<Limits> | false;
  /** Overrides for pushes to closed browsers; see `PUSH_LIMITS`. */
  pushLimits?: Partial<PushLimits>;
  /** Overrides for the mail about what someone missed; see `MISSED_MAIL_TIMING`. */
  missedMailTiming?: Partial<MissedMailTiming>;
  /**
   * How push services can reach whoever runs this server, as a `mailto:` or
   * `https:` address (RFC 8292). OwnBase's own site when not given.
   */
  pushContact?: string;
  /**
   * Tests only, and no command-line flag sets it: lets push addresses be plain
   * `http:` on a private or loopback address, for a local stand-in push
   * service. `allowPrivateHooks` does not do this. Any guest picks their own
   * push address, so letting that flag cover it would let a guest make the
   * server POST to the host's LAN.
   */
  pushAllowPrivate?: boolean;
  /**
   * Copy an existing workspace before upgrading its schema. On by default; see
   * `OpenDbOptions.backupBeforeUpgrade` for when turning it off is reasonable.
   */
  backupBeforeUpgrade?: boolean;
  /**
   * How many days of conversation to keep. Omitted or zero keeps everything,
   * which is the default: a workspace that silently started discarding history
   * would be worse than one that grows.
   *
   * Turning it on is not reversible. What it removes is removed from the
   * database entirely rather than hidden, so restoring it means restoring a
   * backup taken before the sweep ran.
   */
  retentionDays?: number;
  /**
   * Backups taken on a timer into dated folders, keeping the newest few. Off
   * when omitted. Never in an isolated copy, which would otherwise write into,
   * and prune, the original's backups.
   */
  scheduledBackups?: ScheduledBackups;
  /**
   * The desktop app hosting this server backs it up on its own schedule,
   * which the server cannot see, so its status says to ask the app.
   */
  desktopBackups?: boolean;
  /**
   * Takes one backup into `out`, for scheduled backups and the owner's copies.
   * In this process when omitted; the command line passes one that uses a
   * child process, so the copy never holds up chat. With `encryption`, `out`
   * is the encrypted file to write; scheduled backups pass it when they have
   * a passphrase, the owner's copies never do.
   */
  takeBackup?: (
    out: string,
    signal: AbortSignal,
    encryption?: BackupEncryption,
  ) => Promise<BackupManifest>;
  /**
   * Where the owner's downloadable copies are made (P4). By default a
   * `.copies` folder in the scheduled backups' directory when there is one,
   * otherwise one for this workspace in the system's temporary folder. It
   * needs room for a whole copy, and is emptied when the server starts.
   */
  copiesDir?: string;
  /**
   * How many members the workspace's plan includes, for a workspace someone
   * hosts for others (P5). Past it the owner and admins are offered a bigger
   * plan, named and linked when the host gives `planName` and `upgradeUrl`.
   * Nobody is locked out and joining carries on. Omitted, nothing is said.
   */
  memberNotice?: MemberNotice;
  /**
   * Turns on `GET /metrics` in Prometheus's text format, answered only to a
   * request bearing this token (G15). Counts only: no names, ids or text.
   * At least 16 characters. Omitted, the path does not exist.
   */
  metricsToken?: string;
  /**
   * An SMTP account to send email through (G10): links to confirm an
   * address and to set a new password, and invites. Needs `publicUrl`, which
   * the links lead to. Omitted, the server sends no email and offers none of it.
   */
  mail?: MailSettings;
  /**
   * The code that claims a workspace nobody owns yet, when the host gives
   * it (OWNBASE_CLAIM_CODE, P7) rather than letting the server make one.
   * Ignored once someone owns the workspace.
   */
  claimCode?: string;
  /**
   * Parts of the server from outside this package, such as the Enterprise
   * features in ee/ (P6), registered after the server's own routes. See
   * `ServerExtension`. None by default, and the server is complete without.
   */
  extensions?: ServerExtension[];
  /**
   * Starts a copy for looking at, such as a backup restored to check it. The
   * copy holds the original's apps, their signing secrets and its queue of
   * scheduled messages, so an ordinary start would post those messages a
   * second time and call the same apps as the same workspace. An isolated one
   * posts nothing that is due, delivers no app events, refuses every call to
   * an app, and does not announce itself on the network. What was queued stays
   * queued, and goes out if the same data is later started normally.
   */
  isolated?: boolean;
  /**
   * Fetches one link's preview in place of the real fetch, for tests, which
   * cannot reach a page on the public internet. The real one goes through the
   * outbound guard (linkPreview.ts).
   */
  fetchLinkPreview?: (url: string, signal: AbortSignal) => Promise<FetchedPreview | null>;
  /**
   * Sends every GIF provider's requests to this address instead, a server on
   * this machine allowed, for tests, which can reach no provider and hold no
   * key (K21). Set by OWNBASE_GIF_TEST_BASE; never shown to anyone.
   */
  gifTestBase?: string;
  /**
   * Shorter limits on how long a request may take to arrive and a connection
   * may sit idle, for tests, which cannot wait minutes for the real ones
   * (`HTTP_TIMEOUTS` in core/http.ts).
   */
  httpTimeouts?: Partial<HttpTimeouts>;
}
