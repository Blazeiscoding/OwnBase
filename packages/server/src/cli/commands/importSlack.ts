import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { importSlack } from "../../import/slackImport.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";

/** `import-slack`: makes a new workspace from a Slack export. */
export async function importSlackCommand({ values }: CommandContext): Promise<void> {
  if (!values.from) refuse("import-slack needs --from <export.zip>, the export Slack made");
  if (!values.owner)
    refuse("import-slack needs --owner <username>, the Slack username that becomes the owner");
  const started = Date.now();
  // Only a folder that was new or empty is the import's, to say nothing was kept in.
  const freshFolder =
    !existsSync(resolve(values.data)) || readdirSync(resolve(values.data)).length === 0;
  console.log(`
  Importing ${resolve(values.from)} into ${resolve(values.data)}
`);
  try {
    const result = await importSlack({
      from: resolve(values.from),
      dataDir: resolve(values.data),
      owner: values.owner,
      workspaceName: values.name,
      fetchFiles: values["fetch-files"],
      log: (line) => console.log(line),
    });
    const n = (count: number) => count.toLocaleString("en-US");
    const of = (count: number, one: string, many = `${one}s`) =>
      `${n(count)} ${count === 1 ? one : many}`;
    const { counts } = result;
    console.log(`
  Made "${result.workspaceName}" in ${resolve(values.data)} in ${Math.round((Date.now() - started) / 1000)} s
  ${of(counts.people, "person", "people")}, ${of(counts.bots, "bot")}, ${of(counts.channels, "channel")}, ${of(counts.directMessages, "direct or group message")}
  ${of(counts.messages, "message")} (${n(counts.replies)} in threads), ${of(counts.reactions, "reaction")}, ${of(counts.pins, "pin")}, ${of(counts.files, "file")}`);
    if (result.skipped.length) {
      console.log("\n  Left out:");
      for (const { reason, count } of result.skipped) console.log(`    ${n(count)} ${reason}`);
    }
    if (result.missingFiles.length) {
      console.log("\n  Files Slack would not hand over, and where each was shared:");
      for (const { name, where, reason } of result.missingFiles)
        console.log(`    ${name} (${where}): ${reason}`);
    }
    if (result.customEmoji.length)
      console.log(`
  Messages and reactions use custom emoji the export has no pictures for.
  Each shows as :name: until an emoji of that name is added, then as its
  picture. Add them under these names:
    ${result.customEmoji.join(", ")}`);
    console.log(`
  The owner, ${result.owner.displayName} (${result.owner.handle}), signs in with this
  temporary password and then chooses their own:

      ${result.owner.temporaryPassword}

  It is not stored anywhere, so copy it now. Everyone else is deactivated:
  bring them back from People, which gives each a temporary password.
  Start the server with --data ${resolve(values.data)} to open it.
`);
  } catch (err) {
    const message = messageOf(err);
    refuse(
      freshFolder
        ? `${message}
  Nothing from this import was kept.`
        : message,
    );
  }
}
