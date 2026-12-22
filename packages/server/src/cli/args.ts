import { parseArgs } from "node:util";
import type { CommandLineExtension } from "../extensions.js";
import { parseArgsOptions, type EnvName } from "./flags.js";

/**
 * The command line's flags and words, with the flags the build's extensions
 * read (P6) beside the server's own. Their values are read by name, so the
 * server's own keep their types. Throws on an unknown or malformed flag.
 */
export function parseCommandLine(extensions: readonly CommandLineExtension[]) {
  const extensionOptions = Object.fromEntries(
    extensions.flatMap((extension) => Object.entries(extension.options)),
  );
  return parseArgs({
    allowPositionals: true,
    options: {
      ...(extensionOptions as Record<never, never>),
      ...parseArgsOptions(),
    },
  });
}

/** The flags as parsed. */
export type CliValues = ReturnType<typeof parseCommandLine>["values"];

/** What the command line reads from outside its flags. */
export interface CliInputs {
  /** An `OWNBASE_` setting from the environment, by its name without the prefix. */
  env: (name: EnvName) => string | undefined;
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
}

/** What a command is run with. */
export interface CommandContext {
  values: CliValues;
  inputs: CliInputs;
  /** The build's extensions (P6), such as ee/'s, with the flags and help they add. */
  extensions: readonly CommandLineExtension[];
  /** The file the command line runs from. */
  script: string;
}
