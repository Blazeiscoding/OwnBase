import { resolve } from "node:path";
import { exportWorkspace } from "../../import/slackExport.js";
import type { CommandContext } from "../args.js";
import { messageOf, refuse } from "../refuse.js";

/** `export`: writes a workspace out in Slack's export format. */
export async function exportCommand({ values }: CommandContext): Promise<void> {
  if (!values.to) refuse("export needs --to <file.zip>, a new file to write the export to");
  try {
    const result = await exportWorkspace({
      dataDir: resolve(values.data),
      to: resolve(values.to),
      everything: values.everything,
      log: (line) => console.log(line),
    });
    const n = (count: number) => count.toLocaleString("en-US");
    const of = (count: number, one: string, many = `${one}s`) =>
      `${n(count)} ${count === 1 ? one : many}`;
    console.log(`
  Exported to ${resolve(values.to)} (${n(Math.ceil(result.bytes / 1024))} kB)
  ${of(result.people, "person", "people")}, ${of(result.channels, "channel")}, ${of(result.directMessages, "direct or group message")}
  ${of(result.messages, "message")}, ${of(result.files, "file")}, ${of(result.emoji, "custom emoji", "custom emoji")}`);
    if (result.skipped.length) {
      console.log("\n  Left out:");
      for (const { reason, count } of result.skipped) console.log(`    ${n(count)} ${reason}`);
    }
    console.log("");
  } catch (err) {
    refuse(messageOf(err));
  }
}
