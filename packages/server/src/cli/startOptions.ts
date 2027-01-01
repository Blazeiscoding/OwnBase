import { dirname, join, resolve } from "node:path";
import { ACCESS_POLICIES, DEFAULT_PORT, isAccessPolicy } from "@ownbase/protocol";
import type { ScheduledBackups } from "../backups/backupSchedule.js";
import type { BackupEncryption } from "../backups/encryption.js";
import { OffsiteBackups, parseOffsiteUrl } from "../backups/offsite.js";
import {
  ConfigError,
  parseBackupPassphrase,
  parseClaimCode,
  parseLogLevel,
  parseMailSettings,
  parseMemberNotice,
  parseMetricsToken,
  parseNonNegativeNumber,
  parsePort,
  parsePublicUrl,
  parsePushContact,
  parseTrustedProxies,
  parseWholeNumber,
} from "../config.js";
import { relayFromEnvironment } from "../huddles/relay.js";
import { parseIceServers } from "../huddles/rtc.js";
import type { ServerOptions } from "../options.js";
import type { CliInputs, CliValues } from "./args.js";
import { flagOrEnv } from "./flags.js";

/** The backup passphrase, if one is set. Throws `ConfigError` saying what is wrong with it. */
export function parseBackupEncryption(
  values: CliValues,
  { env, readFile }: Pick<CliInputs, "env" | "readFile">,
): BackupEncryption | undefined {
  const passphrase = parseBackupPassphrase({
    direct: env("BACKUP_PASSPHRASE"),
    file: flagOrEnv(values, "backup-passphrase-file", env),
    readFile: (path) => readFile(resolve(path)),
  });
  return passphrase === undefined ? undefined : { passphrase };
}

/** The server's settings from its command line and environment, less what extensions add. */
export type StartOptions = ServerOptions &
  Required<Pick<ServerOptions, "port" | "host" | "retentionDays" | "iceServers">>;

/**
 * Reads the flags and environment the server starts with, without starting
 * anything. Throws `ConfigError` for the first setting that is wrong.
 *
 * @param script the file the command line runs from: a `web/` folder beside
 *   it is the browser client the bundled CLI and Docker image ship.
 */
export function parseStartOptions(
  values: CliValues,
  inputs: CliInputs & { script: string },
): StartOptions {
  const { env, exists, script } = inputs;
  const besideScript = join(dirname(script), "web");
  const webDistPath = values.web
    ? resolve(values.web)
    : exists(besideScript)
      ? besideScript
      : undefined;

  const storageLimitMb = parseNonNegativeNumber(
    flagOrEnv(values, "storage-limit-mb", env),
    "--storage-limit-mb",
    0,
  );
  const minFreeDiskRaw = flagOrEnv(values, "min-free-disk-mb", env);
  const minFreeDiskMb =
    minFreeDiskRaw === undefined
      ? undefined
      : parseNonNegativeNumber(minFreeDiskRaw, "--min-free-disk-mb", 0);
  const abandonedUploadHours = parseNonNegativeNumber(
    flagOrEnv(values, "abandoned-upload-hours", env),
    "--abandoned-upload-hours",
    24,
  );
  // The image's health check reads OWNBASE_PORT too, so the two agree. Empty,
  // as a compose file's ${OWNBASE_PORT:-} sets it, is unset.
  const port = parsePort(values.port ?? (env("PORT")?.trim() || String(DEFAULT_PORT)));
  // Whole days: 1.5 would otherwise be announced as 1.5 and applied as 2.
  const retentionDays = parseWholeNumber(
    flagOrEnv(values, "retention-days", env),
    "--retention-days",
    0,
  );
  const publicUrl =
    values["public-url"] === undefined ? undefined : parsePublicUrl(values["public-url"]);
  const scheduledBackups = scheduledBackupsOption(values, inputs);
  const memberNotice = parseMemberNotice({
    members: flagOrEnv(values, "member-notice", env),
    planName: flagOrEnv(values, "plan-name", env),
    upgradeUrl: flagOrEnv(values, "upgrade-url", env),
  });
  const claimCode = parseClaimCode(env("CLAIM_CODE"));
  const iceServers = parseIceServers(env("ICE_SERVERS"));
  const relay = relayFromEnvironment(env);
  const mail = parseMailSettings({
    smtpUrl: flagOrEnv(values, "smtp-url", env),
    from: flagOrEnv(values, "mail-from", env),
  });
  const metricsToken = parseMetricsToken(
    flagOrEnv(values, "metrics-token", env)?.trim() || undefined,
  );
  // Empty is unset, as a compose file's ${OWNBASE_TRUSTED_PROXIES:-} leaves it.
  const trustedProxiesRaw = flagOrEnv(values, "trusted-proxies", env)?.trim() || undefined;
  // Read here so a list it cannot use stops the server with the flag named.
  if (trustedProxiesRaw !== undefined) parseTrustedProxies(trustedProxiesRaw);
  // Empty is unset, as a compose file's ${OWNBASE_LOG_LEVEL:-} leaves it.
  const logLevel = parseLogLevel(flagOrEnv(values, "log-level", env)?.trim() || undefined);
  const pushContact = parsePushContact(flagOrEnv(values, "push-contact", env)?.trim() || undefined);
  if (abandonedUploadHours <= 0)
    throw new ConfigError("--abandoned-upload-hours must be greater than zero");
  const accessPolicy = values["access-policy"];
  if (accessPolicy !== undefined && !isAccessPolicy(accessPolicy))
    throw new ConfigError(`--access-policy must be one of ${ACCESS_POLICIES.join(", ")}`);

  return {
    dataDir: resolve(values.data),
    maxStorageBytes: Math.round(storageLimitMb * 1024 * 1024),
    ...(minFreeDiskMb === undefined
      ? {}
      : { minFreeDiskBytes: Math.round(minFreeDiskMb * 1024 * 1024) }),
    abandonedUploadTtlMs: Math.round(abandonedUploadHours * 3600_000),
    retentionDays,
    scheduledBackups,
    memberNotice,
    metricsToken,
    claimCode,
    mail,
    port,
    // An isolated copy stays on this machine unless told otherwise, since the
    // people who use the original would otherwise find a second one to sign in to.
    host: values.host ?? (values.isolated ? "127.0.0.1" : "0.0.0.0"),
    workspaceName: values.name,
    // --invite-only is --access-policy invite_only, which outranks it.
    ...(accessPolicy || values["invite-only"]
      ? { accessPolicy: accessPolicy ?? "invite_only" }
      : {}),
    mdns: !values["no-mdns"],
    ...(values["no-release-check"] || env("RELEASE_CHECK") === "off"
      ? { releaseCheck: false }
      : {}),
    isolated: values.isolated,
    webDistPath,
    publicUrl,
    allowPrivateHooks: values["allow-private-hooks"],
    refusePrivateAddresses: values["refuse-private-addresses"],
    pushContact,
    trustProxy: values["trust-proxy"],
    ...(trustedProxiesRaw === undefined ? {} : { trustedProxies: trustedProxiesRaw }),
    backupBeforeUpgrade: !values["skip-upgrade-backup"],
    rateLimits: values["no-rate-limits"] || env("RATE_LIMITS") === "off" ? false : undefined,
    iceServers,
    relay,
    gifTestBase: env("GIF_TEST_BASE") || undefined,
    ...(logLevel === undefined ? {} : { logLevel }),
  };
}

function scheduledBackupsOption(
  values: CliValues,
  inputs: CliInputs,
): ScheduledBackups | undefined {
  const { env } = inputs;
  const dir = flagOrEnv(values, "backup-dir", env);
  const everyRaw = flagOrEnv(values, "backup-every-hours", env);
  const keepRaw = flagOrEnv(values, "backup-keep", env);
  const offsiteRaw = flagOrEnv(values, "backup-offsite", env);
  const offsiteKeepRaw = flagOrEnv(values, "backup-offsite-keep", env);
  if (!dir) {
    if (everyRaw !== undefined || keepRaw !== undefined)
      throw new ConfigError(
        "--backup-every-hours and --backup-keep need --backup-dir, the place to put the backups",
      );
    if (offsiteRaw !== undefined || offsiteKeepRaw !== undefined)
      throw new ConfigError(
        "--backup-offsite needs --backup-dir: each backup is taken there first, then sent",
      );
    return undefined;
  }
  const everyHours = parseWholeNumber(everyRaw, "--backup-every-hours", 24);
  const keep = parseWholeNumber(keepRaw, "--backup-keep", 7);
  if (everyHours < 1) throw new ConfigError("--backup-every-hours must be at least 1");
  if (keep < 1) throw new ConfigError("--backup-keep must be at least 1");
  return {
    dir: resolve(dir),
    everyMs: everyHours * 3600_000,
    keep,
    offsite: offsiteOption(env, offsiteRaw, offsiteKeepRaw, keep),
    encryption: parseBackupEncryption(values, inputs),
  };
}

/** --backup-offsite, its keys from the environment only, so they are not in a process list. */
function offsiteOption(
  env: CliInputs["env"],
  raw: string | undefined,
  keepRaw: string | undefined,
  fallbackKeep: number,
) {
  if (raw === undefined) {
    if (keepRaw !== undefined)
      throw new ConfigError(
        "--backup-offsite-keep needs --backup-offsite, the bucket to keep them in",
      );
    return undefined;
  }
  const accessKeyId = env("BACKUP_OFFSITE_ACCESS_KEY_ID")?.trim();
  const secretAccessKey = env("BACKUP_OFFSITE_SECRET_ACCESS_KEY")?.trim();
  if (!accessKeyId || !secretAccessKey)
    throw new ConfigError(
      "--backup-offsite needs OWNBASE_BACKUP_OFFSITE_ACCESS_KEY_ID and OWNBASE_BACKUP_OFFSITE_SECRET_ACCESS_KEY",
    );
  const keep = parseWholeNumber(keepRaw, "--backup-offsite-keep", fallbackKeep);
  if (keep < 1) throw new ConfigError("--backup-offsite-keep must be at least 1");
  return new OffsiteBackups(
    {
      ...parseOffsiteUrl(raw),
      region: env("BACKUP_OFFSITE_REGION")?.trim() || "auto",
      accessKeyId,
      secretAccessKey,
    },
    keep,
  );
}
