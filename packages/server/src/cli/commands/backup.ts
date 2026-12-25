import { resolve } from "node:path";
import { backupWorkspace, lostAttachmentsNote } from "../../backups/backup.js";
import { previousBackupFolder } from "../../backups/backupSchedule.js";
import { ENCRYPTED_SUFFIX } from "../../backups/sealed.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";
import { parseBackupEncryption } from "../startOptions.js";

/** `backup`: copies a workspace to a new, empty directory, or one encrypted file. */
export async function backupCommand({ values, inputs }: CommandContext): Promise<void> {
  if (!values.out)
    refuse("backup needs --out <dir>, an empty directory to write into", { plain: true });
  const encryption = parseBackupEncryption(values, inputs);
  // An encrypted backup is one file, named so it says what it is.
  const out =
    encryption && !values.out.endsWith(ENCRYPTED_SUFFIX)
      ? resolve(values.out + ENCRYPTED_SUFFIX)
      : resolve(values.out);
  // Named as a scheduled backup is, beside earlier ones: unchanged attachments are linked.
  const linkFrom = encryption ? undefined : await previousBackupFolder(out);
  const manifest = await backupWorkspace({
    dataDir: resolve(values.data),
    out,
    encryption,
    linkFrom,
  }).catch((err: unknown) => refuse(messageOf(err)));
  const totals = Object.entries(manifest.counts)
    .map(([table, n]) => `${n} ${table.replace(/_/g, " ")}`)
    .join(", ");
  console.log(`
  Backed up "${manifest.workspaceName}" to ${out}`);
  if (encryption)
    console.log("  Encrypted with the backup passphrase. Without it, nobody can restore it.");
  console.log(`  Schema v${manifest.schemaVersion}, ${manifest.files.length} attachments`);
  console.log(`  ${totals}
`);
  const lost = lostAttachmentsNote(manifest);
  if (lost)
    console.warn(`  ${lost}
  ownbase-server check-files --data ${resolve(values.data)} lists them all.
`);
}
