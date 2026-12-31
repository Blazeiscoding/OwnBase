import { existsSync, readFileSync } from "node:fs";
import { ConfigError, olderNodeWarning } from "../config.js";
import type { CommandLineExtension } from "../extensions.js";
import { parseCommandLine, type CommandContext } from "./args.js";
import { backupCommand } from "./commands/backup.js";
import { checkFilesCommand } from "./commands/checkFiles.js";
import { exportCommand } from "./commands/export.js";
import { printHelp } from "./commands/help.js";
import { importSlackCommand } from "./commands/importSlack.js";
import { recoverCommand } from "./commands/recover.js";
import { restoreCommand } from "./commands/restore.js";
import { startCommand } from "./commands/start.js";
import { envSetting } from "./flags.js";
import { messageOf, refuse } from "./refuse.js";

export interface CliOptions {
  /** The build's extensions (P6), such as ee/'s, with the flags and help they add. */
  extensions?: readonly CommandLineExtension[];
  /**
   * The file the command line runs from: a backup is taken by running it
   * again, and a `web/` folder beside it is served.
   */
  script: string;
}

/** Each command after the flags, by its name. Each that returns has done its job. */
const COMMANDS = new Map<string, (context: CommandContext) => Promise<void>>([
  ["backup", backupCommand],
  ["verify-backup", (context) => restoreCommand("verify-backup", context)],
  ["restore", (context) => restoreCommand("restore", context)],
  ["check-files", checkFilesCommand],
  ["recover", recoverCommand],
  ["import-slack", importSlackCommand],
  ["export", exportCommand],
]);

/** The `ownbase-server` command line: parses its arguments and does what they ask. */
export async function runServerCli({ extensions = [], script }: CliOptions): Promise<void> {
  // Everything the server and its commands write, a backup or an export too,
  // is this account's alone: folders 0700, files 0600. The desktop app shares
  // its process with its window and keeps the umask it has; the server makes
  // the workspace's folders private itself either way.
  if (process.platform !== "win32") process.umask(0o077);
  const oldNode = olderNodeWarning(process.versions.node);
  if (oldNode) console.warn(`Warning: ${oldNode}`);
  const { values, positionals } = (() => {
    try {
      return parseCommandLine(extensions);
    } catch (err) {
      // An unknown or malformed flag. Node's own message says which one.
      return refuse(
        `${messageOf(err)}
  Run ownbase-server --help to see the options.`,
        { code: 2 },
      );
    }
  })();

  if (values.help) {
    printHelp(extensions);
    process.exit(0);
  }

  const context: CommandContext = {
    values,
    inputs: {
      env: envSetting,
      readFile: (path) => readFileSync(path, "utf8"),
      exists: existsSync,
    },
    extensions,
    script,
  };
  const command = positionals[0];
  const run = command === undefined ? startCommand : COMMANDS.get(command);
  if (!run)
    refuse(`Unknown command "${command}". Run with --help to see what is available.`, {
      plain: true,
    });
  try {
    await run(context);
  } catch (err) {
    // A setting that is wrong, said without a stack trace.
    if (!(err instanceof ConfigError)) throw err;
    refuse(err.message);
  }
  if (command !== undefined) {
    // Exit once what was printed has gone out: on Windows a write to a pipe
    // finishes later, and exiting first cuts it off. A command that found
    // something wrong, such as check-files, has set process.exitCode.
    await Promise.all(
      [process.stdout, process.stderr].map(
        (stream) => new Promise<void>((done) => stream.write("", () => done())),
      ),
    );
    process.exit();
  }
}
