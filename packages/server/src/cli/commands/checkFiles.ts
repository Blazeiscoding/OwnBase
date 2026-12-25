import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { findMissingAttachments } from "../../backups/missingFiles.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";

/**
 * `check-files`: lists attachments whose file is missing or the wrong size,
 * with where each was posted and who sent it. Reads only, so the server can
 * keep running. Ends with 1 when it finds any, for scripts.
 */
export async function checkFilesCommand({ values }: CommandContext): Promise<void> {
  const dataDir = resolve(values.data);
  if (!existsSync(join(dataDir, "workspace.db")))
    refuse(`No workspace database at ${join(dataDir, "workspace.db")}`);
  const { checked, missing } = await findMissingAttachments(dataDir).catch((err: unknown) =>
    refuse(messageOf(err)),
  );
  if (missing.length === 0) {
    console.log(`
  All ${checked.toLocaleString("en-US")} attachments are in place.
`);
    return;
  }
  console.log(`
  ${missing.length} of ${checked.toLocaleString("en-US")} attachments are missing or the wrong size:
`);
  for (const file of missing) {
    const where = file.channelName ? `#${file.channelName}` : `channel ${file.channelId}`;
    const found =
      file.foundBytes === null ? "missing" : `${file.foundBytes} of ${file.bytes} bytes`;
    console.log(`  ${file.id}  ${JSON.stringify(file.fileName)}  ${found}`);
    console.log(
      `    in ${where}, ${file.messageId ? `message ${file.messageId}` : "not posted"}, sent by ${file.uploader ? `@${file.uploader}` : "a removed account"}`,
    );
  }
  console.log(`
  Backups go on without them and list them as lost. Ask each sender to post
  the file again, or put the file back in ${join(dataDir, "files")} under its id.
`);
  process.exitCode = 1;
}
