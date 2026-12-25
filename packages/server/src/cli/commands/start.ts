import { networkInterfaces } from "node:os";
import type { AccessPolicy } from "@ownbase/protocol";
import { describeStartupError, keptSettingsNotes } from "../../config.js";
import type { ServerExtension } from "../../extensions.js";
import { backupInChildProcess } from "../../backups/backupSchedule.js";
import { redactSmtpUrl } from "../../redact.js";
import { createWorkspaceServer, SERVER_VERSION } from "../../server.js";
import type { CommandContext } from "../args.js";
import { envName } from "../flags.js";
import { refuse } from "../refuse.js";
import { parseStartOptions } from "../startOptions.js";

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const ifaces of Object.values(networkInterfaces())) {
    for (const iface of ifaces ?? []) {
      if (iface.family === "IPv4" && !iface.internal) out.push(iface.address);
    }
  }
  return out;
}

/**
 * With no command: starts the server, says where it is and what it was set
 * up with, and stops it on SIGINT or SIGTERM. A setting that is wrong throws
 * `ConfigError`.
 */
export async function startCommand({
  values,
  inputs,
  extensions,
  script,
}: CommandContext): Promise<void> {
  const options = parseStartOptions(values, { ...inputs, script });
  const made: ServerExtension[] = [];
  for (const extension of extensions) {
    made.push(
      await extension.create(
        values as Record<string, string | boolean | undefined>,
        (name) => process.env[envName(name)],
      ),
    );
  }
  const { port, host } = options;
  const loopbackOnly = ["127.0.0.1", "localhost", "::1"].includes(host);
  // parseStartOptions refused any other.
  const accessPolicy = values["access-policy"] as AccessPolicy | undefined;

  const server = await createWorkspaceServer({
    ...options,
    extensions: made,
    // Scheduled backups and the owner's copies, in a child process, so the
    // copy and its checks never hold up chat.
    takeBackup: backupInChildProcess({ script, dataDir: options.dataDir }),
    logger: true,
  }).catch((err: unknown) =>
    refuse(describeStartupError(err, { port, host, dataDir: options.dataDir })),
  );

  console.log(`\n  OwnBase server v${SERVER_VERSION} is running`);
  console.log(`  Data: ${options.dataDir}`);
  if (server.putBack) {
    console.log(`  A restore here was cut off before it finished, so the workspace from`);
    console.log(`  before it was put back from ${server.putBack}`);
    console.log(`  The unfinished copy, in a .restoring- folder beside it, can be deleted.`);
    console.log(`  Run the restore again to finish it.`);
  }
  if (server.upgradeBackup) {
    console.log(`  Upgraded this workspace. The copy from before is at ${server.upgradeBackup}`);
  }
  console.log(`  Local:   http://localhost:${server.port}`);
  if (values.isolated) {
    console.log("  Isolated: scheduled messages wait, apps are sent nothing, and it is");
    console.log("  not announced. Start it without --isolated to let them go.");
  }
  for (const line of keptSettingsNotes({
    name: values.name,
    accessPolicy,
    inviteOnly: values["invite-only"],
    kept: { name: server.workspaceName(), accessPolicy: server.accessPolicy() },
  })) {
    console.log(`  ${line}`);
  }
  if (options.retentionDays > 0) {
    // Said out loud on every start. A setting that quietly discards history is
    // one somebody should be reminded they turned on.
    console.log(`  Retention: conversation older than ${options.retentionDays} days is discarded`);
  }
  if (options.scheduledBackups && !values.isolated) {
    const status = server.backupStatus();
    console.log(
      `  Backups: every ${options.scheduledBackups.everyMs / 3600_000} h to ${options.scheduledBackups.dir}, keeping ${options.scheduledBackups.keep}`,
    );
    if (status?.nextAt) console.log(`  Next backup: ${new Date(status.nextAt).toISOString()}`);
    console.log(
      options.scheduledBackups.encryption
        ? "  Encrypted: each backup is sealed with the backup passphrase. Without it, nobody can restore them."
        : "  Not encrypted: set OWNBASE_BACKUP_PASSPHRASE to seal them",
    );
    if (options.scheduledBackups.offsite) {
      console.log(
        `  Offsite: each backup also goes to ${options.scheduledBackups.offsite.where}, keeping ${options.scheduledBackups.offsite.keep}`,
      );
    }
  }
  for (const extension of made) {
    const status = extension.status?.();
    if (status) console.log(`  ${status.summary}`);
  }
  if (options.mail) {
    console.log(
      `  Email: from ${options.mail.from} through ${redactSmtpUrl(options.mail.smtpUrl)}`,
    );
  }
  if (options.memberNotice) {
    const plan = options.memberNotice.planName
      ? `the ${options.memberNotice.planName} plan`
      : "the plan";
    console.log(
      `  Members: ${plan} includes ${options.memberNotice.members}. Past that, the owner and admins are told`,
    );
  }
  for (const addr of loopbackOnly ? [] : lanAddresses()) {
    console.log(`  Network: http://${addr}:${server.port}  <- share this with your team`);
  }
  if (server.claimCode) {
    console.log("");
    console.log("  This workspace has no owner yet.");
    console.log(`  Claim code: ${server.claimCode}`);
    if (options.publicUrl) {
      // Behind a proxy or tunnel every request arrives from this machine, so
      // none of them is let off.
      console.log("  With --public-url set, enter it when you create that account,");
      console.log("  from this machine too.");
    } else {
      console.log("  Creating the first account from this machine does not need it.");
      console.log("  From anywhere else, enter it when you create that account.");
    }
  }
  console.log("");

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void server.stop().then(() => process.exit(0));
    });
  }
}
