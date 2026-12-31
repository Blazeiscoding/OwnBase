import {
  ACCESS_POLICIES,
  DEFAULT_PORT,
  isAccessPolicy,
  type AccessPolicy,
  type ID,
} from "@ownbase/protocol";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import { registerAccounts } from "./accounts/feature.js";
import { registerApps } from "./apps/feature.js";
import { registerAdmin } from "./admin/feature.js";
import { passwordCost } from "./auth.js";
import { registerExperimental } from "./admin/experimental.js";
import { checkWorkspaceOptions, createWorkspace, type WorkspaceChange } from "./admin/workspace.js";
import { registerBackups, scheduledBackupsOf } from "./backups/feature.js";
import { type BackupScheduleStatus } from "./backups/backupSchedule.js";
import { registerChannels } from "./channels/feature.js";
import {
  ConfigError,
  parseMailSettings,
  parseMetricsToken,
  parsePort,
  parsePushContact,
} from "./config.js";
import { BackgroundWork } from "./core/background.js";
import { createCommits } from "./core/commit.js";
import { Confirmations } from "./core/confirmations.js";
import { rationWith, type ServerContext } from "./core/context.js";
import { createHttp } from "./core/http.js";
import { Lifecycle } from "./core/lifecycle.js";
import { Network } from "./core/network.js";
import { openDb } from "./db.js";
import type { ServerOptions } from "./options.js";
import { maxFileSizeOf, registerFiles } from "./files/feature.js";
import { Gateway } from "./gateway.js";
import { registerHuddles } from "./huddles/feature.js";
import type { HuddleRooms } from "./huddles/rooms.js";
import { DEFAULT_LIMITS, RateLimiter } from "./limits.js";
import { advertise, type MdnsHandle } from "./mdns.js";
import { createMetrics } from "./metrics.js";
import { registerMessages } from "./messages/feature.js";
import {
  holdWorkspace,
  tightenPrivate,
  type Tightened,
  type WorkspaceHold,
} from "./core/ownership.js";
import { eventLogId, workspaceDatabase } from "./core/workspaceFile.js";
import { registerPeople } from "./people/feature.js";
import { registerPolls } from "./polls/feature.js";
import { serverRelaySchema, type ServerRelay } from "./huddles/relay.js";
import { registerReminders } from "./reminders/feature.js";
import { registerPush } from "./push/feature.js";
import { createRouter } from "./route.js";
import { registerEmail } from "./email/feature.js";
import { registerEmoji } from "./emoji/feature.js";
import { registerGifs } from "./gifs/feature.js";
import { registerAi } from "./ai/feature.js";
import { registerCallNotes } from "./ai/notesFeature.js";
import { registerGroups } from "./groups/feature.js";
import { registerSaved } from "./saved/feature.js";
import { registerScheduled } from "./scheduled/feature.js";
import { registerSearch } from "./search/feature.js";
import { registerSharing } from "./sharing/feature.js";
import { registerExtensions } from "./extensionHost.js";
import { registerWelcome } from "./welcome/feature.js";
import { EVENT_PRUNE_STEP, Store } from "./store.js";
import { registerThreads } from "./threads/feature.js";
import { SERVER_VERSION } from "./version.js";
import { servedWebBuild } from "./webClient.js";
import type { WorkspaceIcon } from "./core/workspaceIcon.js";

export type { ServerOptions } from "./options.js";
export { GUEST_SESSION_TTL_MS } from "./accounts/guests.js";
export { SERVER_VERSION };

export interface WorkspaceServer {
  /** Identifies this running instance for public-route verification; changes on every start. */
  instanceId: string;
  port: number;
  store: Store;
  gateway: Gateway;
  /** Who is in which huddle and the rings, for tests and diagnostics. */
  huddles: HuddleRooms;
  /**
   * The code needed to claim an unowned workspace from off this machine. Null
   * once someone owns it. The host prints it; it is not served over the API.
   */
  claimCode: string | null;
  /** The copy taken before this start upgraded the workspace, if it did. */
  upgradeBackup: string | null;
  /**
   * Where the workspace was put back from, when a restore was cut off between
   * moving it aside and moving the restored copy in. Null on any other start.
   */
  putBack: string | null;
  /** Posts anything now due. Runs on a timer; exposed so tests need not wait. */
  flushScheduled: () => void;
  /**
   * Removes a page of committed attachment deletions due by `now` (default:
   * the present), going on with the next page on a later turn if it was full.
   */
  flushFileDeletions: (now?: number) => Promise<void>;
  /** Frees uploads nobody attached. Runs on a timer; exposed so tests need not wait. */
  expireAbandonedUploads: () => number;
  /**
   * Discards conversation past the retention window, returning how many
   * messages went. Runs on a timer; exposed so tests need not wait.
   */
  applyRetention: () => number;
  /**
   * What the hourly timer runs: retention passes until the backlog is gone or
   * the round's budget is spent, yielding between them. Never rejects; a
   * failure is logged and counted in the workspace status.
   */
  sweepRetention: () => Promise<number>;
  /** How scheduled backups are going; null when they are off. */
  backupStatus: () => BackupScheduleStatus | null;
  /**
   * Takes a scheduled backup now, or waits for the one running. Runs on a
   * timer; exposed so tests need not wait. Never rejects; see `backupStatus`.
   */
  runBackup: () => Promise<void>;
  /** Delivers a bounded batch of committed integration events. */
  flushEventDeliveries: () => Promise<void>;
  /** Resolves once every push to a closed browser asked for so far was sent or given up. */
  flushPushes: () => Promise<void>;
  /** Resolves once every email asked for so far was sent or given up (G10). */
  flushMail: () => Promise<void>;
  /** Sends every shared channel's waiting changes to the other server now (K32). */
  flushSharing: () => Promise<void>;
  /**
   * Changes the address others reach this server on while it runs, or clears
   * it with null. A desktop host that opens a tunnel learns the address only
   * after starting, and loses it when the tunnel closes. While one is set, as
   * with `publicUrl`, no request counts as coming from this machine.
   */
  setPublicUrl: (url: string | null) => void;
  /** Trusts a loopback connector's client-address headers only while it is in use. */
  setTrustLoopbackProxy: (enabled: boolean) => void;
  /** Replaces the STUN and TURN servers that calls started from now on are given. */
  setIceServers: (servers: NonNullable<ServerOptions["iceServers"]>) => void;
  /** Replaces the relay that calls started from now on are given, or removes it with null. */
  setRelay: (relay: ServerRelay | null) => void;
  /** Why the relay gave calls no password last time it was asked, until it does. */
  relayError: () => string | null;
  /** Who may join: invited accounts, any account, or guests too. */
  accessPolicy: () => AccessPolicy;
  /**
   * Changes who may join, as the host, by the same rule as an owner or admin
   * in Workspace settings. Turning guests off signs every guest out at once,
   * their sockets included, and everyone signed in is told.
   */
  setAccessPolicy: (policy: AccessPolicy) => void;
  /** The workspace's id: made once, kept through renames, moves and restores. */
  workspaceId: () => ID;
  workspaceName: () => string;
  /**
   * Renames the workspace while it runs, as the host, by the same rule as an
   * owner or admin: 1 to 80 characters without control characters, trimmed.
   * Everyone signed in is told at once, the network announcement changes,
   * and the name is stored for the next start.
   */
  setWorkspaceName: (name: string) => void;
  workspaceIcon: () => WorkspaceIcon | null;
  /**
   * Calls `listener` whenever the workspace is renamed, who may join changes
   * or its icon does, by its host or by an owner or admin, so whatever shows
   * any of them outside the workspace can follow. Returns how to stop.
   */
  onWorkspaceChange: (listener: (change: WorkspaceChange) => void) => () => void;
  /**
   * Announces the workspace on the local network afresh. The announcement is
   * made on the interfaces there were when it started, so after the computer
   * wakes or changes network it has to be made again to be found. Does
   * nothing when announcing is off or the workspace is stopping.
   */
  reannounce: () => void;
  /** How many people are connected now, each counted once however many devices they use. */
  connectedPeople: () => number;
  /** Calls `listener` whenever that count may have changed. Returns how to stop. */
  onConnectedChange: (listener: () => void) => () => void;
  /** How many accounts there are; none until the owner's is made. */
  accountCount: () => number;
  stop: () => Promise<void>;
}

export type { WorkspaceChange } from "./admin/workspace.js";

/**
 * Takes others' permissions off a workspace that a server from before made
 * readable by every account on the machine: its folder, database, attachments
 * and scheduled backups. New ones are made private; this is for the old.
 */
function tightenWorkspace(dataDir: string, backupsDir: string | undefined): Tightened {
  const db = workspaceDatabase(dataDir);
  return tightenPrivate([
    resolve(dataDir),
    db,
    `${db}-wal`,
    `${db}-shm`,
    join(dataDir, "files"),
    ...(backupsDir ? [resolve(backupsDir)] : []),
  ]);
}

/** Says once what tightenWorkspace changed, and what other accounts may still read. */
function logTightened(log: FastifyBaseLogger, { tightened, left }: Tightened): void {
  if (tightened.length > 0)
    log.warn(
      { paths: tightened },
      "other accounts on this machine could read the workspace, so it is now this account's alone",
    );
  for (const { path, reason } of left)
    log.warn(
      { path, reason },
      "other accounts on this machine may read this part of the workspace, and it could not be made private",
    );
}

export async function createWorkspaceServer(opts: ServerOptions): Promise<WorkspaceServer> {
  // Whatever stops the start after the workspace is taken gives it back, so a
  // failed start, such as a port in use, does not keep it from the next one.
  const ownership: { hold: WorkspaceHold | null } = { hold: null };
  try {
    return await startWorkspaceServer(opts, ownership);
  } catch (err) {
    ownership.hold?.release();
    throw err;
  }
}

async function startWorkspaceServer(
  opts: ServerOptions,
  ownership: { hold: WorkspaceHold | null },
): Promise<WorkspaceServer> {
  const instanceId = randomUUID();
  const extensions = opts.extensions ?? [];
  // Refuses a bad OWNBASE_PASSWORD_COST before anyone tries to sign in.
  passwordCost();
  if (
    opts.maxStorageBytes !== undefined &&
    (!Number.isSafeInteger(opts.maxStorageBytes) || opts.maxStorageBytes < 0)
  ) {
    throw new Error("maxStorageBytes must be a non-negative safe integer");
  }
  if (
    opts.minFreeDiskBytes !== undefined &&
    (!Number.isSafeInteger(opts.minFreeDiskBytes) || opts.minFreeDiskBytes < 0)
  ) {
    throw new Error("minFreeDiskBytes must be a non-negative safe integer");
  }
  // Zero would sweep uploads the moment they land, taking working ones with it.
  if (
    opts.abandonedUploadTtlMs !== undefined &&
    (!Number.isSafeInteger(opts.abandonedUploadTtlMs) || opts.abandonedUploadTtlMs <= 0)
  ) {
    throw new Error("abandonedUploadTtlMs must be a positive safe integer");
  }
  if (
    opts.retentionDays !== undefined &&
    (!Number.isSafeInteger(opts.retentionDays) || opts.retentionDays < 0)
  ) {
    throw new Error("retentionDays must be a non-negative safe integer");
  }
  // Checked here as well as by the CLI, so the desktop app's embedded server
  // and anyone calling this directly get the same refusal.
  parseMetricsToken(opts.metricsToken);
  parsePushContact(opts.pushContact);
  if (opts.port !== undefined) parsePort(opts.port, "port");
  // Before the database opens, so a refused start leaves nothing open in the folder.
  checkWorkspaceOptions(opts);
  if (opts.mail) {
    parseMailSettings({ smtpUrl: opts.mail.smtpUrl, from: opts.mail.from });
    // A link built on the Host a request named would lead wherever the asker
    // chose, with someone's token in it.
    if (!opts.publicUrl)
      throw new ConfigError(
        "Sending email needs --public-url, the address the links in each mail lead to",
      );
  }
  const network = new Network(opts);
  // Before the database opens, so a refused relay leaves nothing open in the folder.
  if (opts.relay) serverRelaySchema.parse(opts.relay);
  const scheduled = await scheduledBackupsOf(opts);
  const dbPath = opts.dataDir === ":memory:" ? ":memory:" : workspaceDatabase(opts.dataDir);
  // Before anything reads or changes the folder: a second server would keep
  // its own count of the attachments and run its own queue and clean-up.
  let putBack: string | null = null;
  if (opts.dataDir !== ":memory:") {
    const hold = holdWorkspace(opts.dataDir, "a server");
    ownership.hold = hold;
    putBack = hold.putBack;
  }
  let upgradeBackup: string | null = null;
  const unprunedCopies: { file: string; error: Error }[] = [];
  const db = openDb(dbPath, undefined, {
    backupBeforeUpgrade: opts.backupBeforeUpgrade,
    onUpgradeBackup: (file) => (upgradeBackup = file),
    onUpgradeBackupPruneFailure: (file, error) => unprunedCopies.push({ file, error }),
  });
  const tightened =
    opts.dataDir === ":memory:" ? null : tightenWorkspace(opts.dataDir, scheduled?.dir);
  const store = new Store(db);
  const { settings } = store;
  const logId = eventLogId(opts.dataDir, settings.get("experimental").fasterWrites);

  const { app, runningHandlers } = await createHttp({
    logger: opts.logger,
    maxFileSize: maxFileSizeOf(opts),
    webDistPath: opts.webDistPath,
    timeouts: opts.httpTimeouts,
  });
  // Before any route, so every request is counted.
  const metrics = opts.metricsToken ? createMetrics(app, opts.metricsToken) : null;
  if (putBack) {
    app.log.warn(
      { from: putBack },
      "a restore here was cut off before it finished, so the workspace from before it was put back",
    );
  }
  if (tightened) logTightened(app.log, tightened);
  if (upgradeBackup) {
    app.log.info({ file: upgradeBackup }, "backed up the workspace before upgrading it");
  }
  for (const { file, error } of unprunedCopies) {
    app.log.warn({ file, err: error }, "could not remove an older pre-upgrade copy");
  }

  /**
   * Rationing. The cap on concurrent password hashing keeps one burst from
   * exhausting this machine; this keeps a patient caller from grinding away at
   * it all day, which that cap alone does nothing about.
   */
  const limiter =
    opts.rateLimits === false
      ? null
      : new RateLimiter({ ...DEFAULT_LIMITS, ...(opts.rateLimits ?? {}) });
  const rationAll = rationWith(limiter);
  const ration: ServerContext["ration"] = (name, key) => rationAll([[name, key]]);

  const gateway = new Gateway(
    store,
    limiter,
    (req) => network.callerAddress(req),
    (err, where) =>
      app.log.error({ err, where }, "socket work failed; its socket closes to reconnect"),
  );

  // A change's events leave before the answer to the request that made it, as
  // clients expect, though the gateway holds a socket's frames to the turn's end.
  app.addHook("onSend", async () => gateway.flush());

  store.outbox.connect(gateway, (err, what) =>
    app.log.error({ err, what }, "could not tell someone of a committed change"),
  );

  const background = new BackgroundWork(app.log);
  const { recordEvent, mutate, onRecorded, onPublished } = createCommits({
    store,
    gateway,
    log: app.log,
    background,
  });
  const lifecycle = new Lifecycle();
  // Old events go a step a turn, with requests served between the steps.
  const pruneEventsTo = lifecycle.laterTurn((cutoff: number) =>
    background.maintain("events", () => {
      if (store.pruneEventsStep(cutoff) === EVENT_PRUNE_STEP) pruneEventsTo(cutoff);
    }),
  );
  lifecycle.hourly(() => background.maintain("events", () => pruneEventsTo(store.eventsCutoff())));

  const confirmations = new Confirmations();
  const router = createRouter({
    app,
    sessionUser: (tokenHash) => store.accounts.getSessionUser(tokenHash),
    mustChangePassword: (userId) => store.accounts.mustChangePassword(userId),
    confirmedLately: (tokenHash) => confirmations.holds(tokenHash),
    appForToken: (tokenHash) => store.apps.forToken(tokenHash),
    appForAppLevelToken: (tokenHash) => store.apps.forAppLevelToken(tokenHash),
  });

  const ctx: ServerContext = {
    opts,
    app,
    log: app.log,
    db,
    store,
    settings,
    gateway,
    route: router.route,
    requireUser: router.signedIn,
    ticketFor: router.ticketFor,
    mediaTicketFor: router.mediaTicketFor,
    confirmations,
    ration,
    rationAll,
    limiter,
    recordEvent,
    mutate,
    onRecorded,
    onPublished,
    background,
    network,
    lifecycle,
  };
  const workspace = createWorkspace(ctx);
  registerExperimental(ctx);
  const workspaceName = () => settings.get("workspaceName");

  const files = registerFiles(ctx);
  const backups = registerBackups(ctx, { files, scheduled });

  const gifs = registerGifs(ctx);
  const ai = registerAi(ctx);
  const messages = registerMessages(ctx, { gifs, storage: files.storage });
  const polls = registerPolls(ctx);
  const { posting } = messages;

  const huddles = registerHuddles(ctx, { posting });

  const channels = registerChannels(ctx);
  const { joinPublicChannels } = channels;

  const email = registerEmail(ctx);
  const welcome = registerWelcome(ctx, { posting });
  registerCallNotes(ctx, {
    setup: ai.notesSetup,
    rooms: huddles.rooms,
    posting,
    keepFile: files.keepCopy,
    account: welcome.account,
  });
  const accounts = registerAccounts(ctx, {
    joinPublicChannels,
    iconVersion: () => workspace.icon()?.version ?? null,
    emailOn: email.on,
    welcome,
  });
  const admin = registerAdmin(ctx, {
    instanceId,
    workspace,
    messages,
    files,
    backups,
    // Read when the status is asked for, by which time the apps are registered.
    appSockets: () => apps.appSockets(),
  });
  const people = registerPeople(ctx);
  const threads = registerThreads(ctx);
  const apps = registerApps(ctx, { messages });
  const scheduledMessages = registerScheduled(ctx, { posting });
  const saved = registerSaved(ctx);
  const emoji = registerEmoji(ctx);
  const groups = registerGroups(ctx);
  const search = registerSearch(ctx);
  const push = registerPush(ctx);
  const reminders = registerReminders(ctx, { reminderDue: push.reminderDue });
  const sharing = registerSharing(ctx, {
    posting,
    updateMessage: messages.updateMessage,
    removeMessage: messages.removeMessage,
    files,
  });

  // Read once: the client's files change with the server's, and it restarts.
  const webBuild = servedWebBuild(opts.webDistPath);
  gateway.useSnapshot(
    (user) => ({
      ...reminders.snapshot(user),
      ...polls.snapshot(user),
      ...saved.snapshot(user),
      ...threads.snapshot(user),
      ...channels.snapshot(user),
      ...people.snapshot(user),
      ...workspace.snapshot(user),
      ...emoji.snapshot(),
      ...gifs.snapshot(),
      ...ai.snapshot(),
      ...groups.snapshot(user),
      ...search.snapshot(user),
      logId,
      ...(webBuild ? { webBuild } : {}),
    }),
    () => store.people.listJson(),
  );

  await registerExtensions(ctx, { accounts, welcome, email });
  metrics?.serve({
    status: admin.status,
    liveSessions: () => store.accounts.liveSessions(),
    eventsWritten: () => store.currentSeq(),
    storedFiles: () => files.storage.count,
    huddles: () => huddles.rooms.occupancy(),
    pushes: push.counts,
  });

  const port = opts.port ?? DEFAULT_PORT;
  const host = opts.host ?? "0.0.0.0";
  gateway.attach(app.server);
  try {
    await app.listen({ port, host });
  } catch (err) {
    await gateway.close();
    store.outbox.close();
    await app.close();
    db.close();
    throw err;
  }
  const actualPort = (app.server.address() as { port: number }).port;
  ownership.hold?.describe({ port: actualPort });

  let mdnsHandle: MdnsHandle | null = null;
  // An isolated copy shares the original's name, and would be offered to
  // people looking for the real one.
  const announcing = opts.mdns !== false && !opts.isolated;
  const announcement = () => ({
    name: workspaceName(),
    port: actualPort,
    instanceId,
    iconVersion: workspace.icon()?.version ?? null,
  });
  if (announcing) {
    mdnsHandle = advertise(announcement());
  }
  const announce = () => {
    if (!announcing || lifecycle.closing) return;
    mdnsHandle?.stop();
    // Losing the announcement is not worth failing what asked for it: the
    // workspace still answers at its address, and the next call tries again.
    try {
      mdnsHandle = advertise(announcement());
    } catch {
      mdnsHandle = null;
    }
  };

  workspace.onChange((change) => {
    if (change.workspaceName !== undefined || change.iconVersion !== undefined) announce();
  });

  await lifecycle.start();

  let stopping: Promise<void> | null = null;
  // The stages of stopping that have finished. A stop that fails part-way
  // can be asked again, and the next try picks up at the first stage not yet
  // done instead of repeating the failure or a stage that must happen once.
  const stopped = {
    started: false,
    gateway: false,
    http: false,
    extensions: false,
    backups: false,
    drained: false,
    database: false,
  };

  return {
    port: actualPort,
    instanceId,
    store,
    gateway,
    huddles: huddles.rooms,
    claimCode: settings.get("claimCode"),
    upgradeBackup,
    putBack,
    flushScheduled: scheduledMessages.flush,
    flushFileDeletions: files.flushFileDeletions,
    expireAbandonedUploads: files.expireAbandonedUploads,
    applyRetention: messages.applyRetention,
    sweepRetention: messages.sweepRetention,
    backupStatus: backups.status,
    runBackup: backups.runNow,
    flushEventDeliveries: apps.flushEventDeliveries,
    flushPushes: push.settled,
    flushMail: email.settled,
    flushSharing: sharing.flush,
    setPublicUrl: (url) => network.setPublicUrl(url),
    setTrustLoopbackProxy: (enabled) => network.setTrustLoopbackProxy(enabled),
    setIceServers: (servers) => huddles.setIceServers(servers),
    setRelay: (next) => huddles.setRelay(next),
    relayError: () => huddles.relayError(),
    accessPolicy: workspace.accessPolicy,
    setAccessPolicy: (policy) => {
      if (!isAccessPolicy(policy)) throw new TypeError(`policy must be one of ${ACCESS_POLICIES}`);
      workspace.changeAccessPolicy(policy, null);
    },
    workspaceId: () => settings.get("workspaceId"),
    workspaceName,
    setWorkspaceName: (value) => {
      workspace.rename(value, null);
    },
    workspaceIcon: workspace.icon,
    onWorkspaceChange: workspace.onChange,
    reannounce: () => announce(),
    connectedPeople: () => gateway.onlineUserIds().length,
    onConnectedChange: (listener) => gateway.onPresenceChange(listener),
    accountCount: () => store.people.count(),
    stop: () => {
      if (stopping) return stopping;
      if (!stopped.started) {
        stopped.started = true;
        mdnsHandle?.stop();
        // Before waiting on anything, so whatever is waiting on an app hears
        // about it now rather than at the end of its timeout.
        lifecycle.close();
      }
      stopping = (async () => {
        if (!stopped.gateway) {
          await gateway.close();
          store.outbox.close();
          stopped.gateway = true;
        }
        if (!stopped.http) {
          await app.close();
          stopped.http = true;
        }
        if (!stopped.extensions) {
          for (const extension of extensions) await extension.stop?.();
          stopped.extensions = true;
        }
        if (!stopped.backups) {
          await backups.stop();
          stopped.backups = true;
        }
        if (!stopped.drained) {
          // Nothing new can arrive now, so this set only shrinks.
          while (runningHandlers.size > 0) await Promise.all(runningHandlers);
          await lifecycle.drain();
          stopped.drained = true;
        }
        if (!stopped.database) {
          db.close();
          stopped.database = true;
        }
        // Last, once nothing of this server can touch the folder again.
        ownership.hold?.release();
      })().catch((error: unknown) => {
        // Still held, and still stoppable: the next stop() carries on from here.
        stopping = null;
        throw error;
      });
      return stopping;
    },
  };
}
