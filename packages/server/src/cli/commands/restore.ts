import { resolve } from "node:path";
import { inventoryBackup, restoreWorkspace, verifyBackup } from "../../backups/backup.js";
import { withAnyBackupFolder } from "../../backups/sealed.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";
import { parseBackupEncryption } from "../startOptions.js";

/** One line when a backup was taken without attachments already missing, or null. */
function lostLine(lost: number): string | null {
  if (lost === 0) return null;
  return `  It lists ${lost} ${lost === 1 ? "attachment" : "attachments"} missing from the workspace when it was taken; ${lost === 1 ? "that file is" : "those files are"} not in it.`;
}

/**
 * `verify-backup` checks a backup and lists what starting it would reach;
 * `restore` replaces --data with it, after verifying it.
 */
export async function restoreCommand(
  command: "verify-backup" | "restore",
  { values, inputs }: CommandContext,
): Promise<void> {
  if (!values.from)
    refuse(`${command} needs --from <dir or .zip>, the backup or a downloaded copy`, {
      plain: true,
    });
  const encryption = parseBackupEncryption(values, inputs);
  try {
    // A downloaded copy is a zip of a backup, and an encrypted backup one
    // sealed; either is unpacked beside itself while it is used.
    await withAnyBackupFolder(resolve(values.from), encryption?.passphrase, async (from, info) => {
      if (command === "verify-backup") {
        const manifest = await verifyBackup(from);
        const when = new Date(manifest.createdAt).toISOString();
        console.log(`
  Backup of "${manifest.workspaceName}" is intact${info.encrypted ? ", and the passphrase opens it" : ""}`);
        console.log(
          `  Taken ${when} by server v${manifest.serverVersion}, schema v${manifest.schemaVersion}`,
        );
        const lost = lostLine(manifest.lost?.length ?? 0);
        if (lost) console.log(lost);
        console.log("");
        const found = inventoryBackup(from);
        const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
        console.log("  Starting it would reach outside the backup:");
        if (found.appAddresses.length === 0) console.log("    No app addresses.");
        else {
          console.log(`    ${count(found.appAddresses.length, "app address", "app addresses")}:`);
          for (const { origin, uses } of found.appAddresses) {
            console.log(`      ${origin} (${uses.join(", ")})`);
          }
          console.log("    Their signing secrets are in the backup, so a copy calls them");
          console.log("    as this workspace.");
        }
        const { waiting, earliestAt } = found.scheduled;
        if (waiting > 0) {
          console.log(
            `    ${count(waiting, "scheduled message waits", "scheduled messages wait")} to be posted, the earliest at ${new Date(earliestAt!).toISOString()}.`,
          );
          console.log("    Any already due are posted as soon as it starts.");
        }
        if (found.undeliveredEvents > 0) {
          console.log(
            `    ${count(found.undeliveredEvents, "app event waits", "app events wait")} to be delivered.`,
          );
        }
        console.log(
          `    ${count(found.sessions, "sign-in", "sign-ins")} still valid, including any ended since it was taken.`,
        );
        console.log(`
  Not in any backup, so set them again where it is restored: --public-url,
  --retention-days, --storage-limit-mb, --allow-private-hooks,
  --refuse-private-addresses, --trust-proxy, --trusted-proxies,
  OWNBASE_ICE_SERVERS, the call relay, and any proxy or certificate in front
  of the server.

  To look inside it first, restore it into a new directory and start that
  with --isolated. Its apps and scheduled messages wait until it is started
  without it.
`);
      } else {
        const { manifest, supersededDir } = await restoreWorkspace({
          backupDir: from,
          dataDir: resolve(values.data),
        });
        console.log(`
  Restored "${manifest.workspaceName}" into ${resolve(values.data)}`);
        const lost = lostLine(manifest.lost?.length ?? 0);
        if (lost) console.log(lost);
        if (supersededDir) console.log(`  The previous data directory is kept at ${supersededDir}`);
        console.log("");
      }
    });
  } catch (err) {
    refuse(messageOf(err));
  }
}
