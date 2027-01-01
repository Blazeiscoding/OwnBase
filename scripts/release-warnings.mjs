/**
 * Finds what someone should know before updating to a release, for the
 * "Before you update" section that opens its notes
 * (scripts/release-manifest.mjs, `--warnings`). It compares the released
 * commit with the newest release before it, as scripts/release-changes.mjs
 * does, and reports two things:
 *
 * - The workspace database moving to a newer schema: the number of entries in
 *   `MIGRATIONS` in packages/server/src/db.ts, which is `SCHEMA_VERSION`, at
 *   each of the two commits. A server refuses a database newer than it knows,
 *   so once a workspace has moved the release before cannot open it.
 * - Changes that may stop an existing setup from starting, which a pull
 *   request's author marks on purpose with a line in a commit message that
 *   starts `Before you update:`. Every commit between the two releases is
 *   read, the pull requests' own commits as well as the merges.
 *
 *   node scripts/release-warnings.mjs --revision <sha> --tag <tag> --out <file>
 *
 * Needs the whole history and its tags (a checkout with fetch-depth: 0), and
 * nothing else: no token. Writes `{ previousTag, schema, setup }`, where
 * `schema` is `{ from, to }` or null and `setup` lists the marked lines.
 * Without a release before, `previousTag` is null and there is nothing to warn
 * about. Any other failure stops it, since a release whose notes left out a
 * database move would be worse than one that waited.
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { previousTag } from "./release-changes.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Where the migrations are, relative to the repository's root. */
export const MIGRATIONS_FILE = "packages/server/src/db.ts";

/** The line a commit message carries for a change that may stop a setup from starting. */
const MARKER = /^[ \t]*Before you update:[ \t]*(.*?)[ \t]*$/gm;

/**
 * How many entries the `MIGRATIONS` array literal in db.ts's source has,
 * which is the schema version that source builds; null when there is no such
 * array. Comments, strings and nested brackets are skipped, so a comma or a
 * bracket inside a migration's SQL counts for nothing.
 */
export function migrationCount(source) {
  const start = /\bconst MIGRATIONS\b[^=]*=\s*\[/.exec(source);
  if (!start) return null;
  let count = 0;
  let filled = false;
  let depth = 0;
  // Each open template literal's `${` depth, for one nested inside another.
  const templates = [];
  let at = start.index + start[0].length;
  const skipQuoted = (quote) => {
    for (at++; at < source.length && source[at] !== quote; at++) if (source[at] === "\\") at++;
  };
  // Leaves `at` on the closing backtick, or on the `{` of a `${`.
  const skipTemplate = () => {
    for (at++; at < source.length; at++) {
      if (source[at] === "\\") at++;
      else if (source[at] === "`") return;
      else if (source[at] === "$" && source[at + 1] === "{") {
        templates.push(depth);
        depth++;
        at++;
        return;
      }
    }
  };
  for (; at < source.length; at++) {
    const char = source[at];
    const next = source[at + 1];
    if (char === "/" && next === "/") {
      at = source.indexOf("\n", at);
      if (at === -1) return null;
    } else if (char === "/" && next === "*") {
      at = source.indexOf("*/", at + 2) + 1;
      if (at === 0) return null;
    } else if (/\s/.test(char)) continue;
    else if (char === "'" || char === '"') {
      skipQuoted(char);
      filled = true;
    } else if (char === "`") {
      skipTemplate();
      filled = true;
    } else if (char === "}" && templates.at(-1) === depth - 1) {
      // The end of a `${…}`: the template literal goes on.
      depth = templates.pop();
      skipTemplate();
    } else if (char === "(" || char === "[" || char === "{") {
      depth++;
      filled = true;
    } else if (char === ")" || char === "]" || char === "}") {
      if (depth === 0) {
        if (char !== "]") return null;
        return count + (filled ? 1 : 0);
      }
      depth--;
    } else if (char === "," && depth === 0) {
      if (filled) count++;
      filled = false;
    } else filled = true;
  }
  return null;
}

/** The schema version the source at `ref` builds. */
export function schemaVersionAt({ cwd = process.cwd(), ref }) {
  const count = migrationCount(git(cwd, "show", `${ref}:${MIGRATIONS_FILE}`));
  if (count === null) throw new Error(`no MIGRATIONS array in ${MIGRATIONS_FILE} at ${ref}`);
  return count;
}

/** The `Before you update:` lines in commit messages, each once, oldest first. */
export function setupWarnings(messages) {
  const lines = [];
  for (const [, line] of messages.matchAll(MARKER))
    if (line && !lines.includes(line)) lines.push(line);
  return lines;
}

/**
 * What to warn about before updating from the newest release `revision`
 * contains, other than `tag`, to `revision`.
 */
export function releaseWarnings({ cwd = process.cwd(), revision, tag }) {
  const earlier = git(cwd, "tag", "--list", "v*", "--merged", revision)
    .split("\n")
    .filter((one) => one && one !== tag);
  if (earlier.length === 0) return { previousTag: null, schema: null, setup: [] };
  const from = previousTag({ cwd, revision, tag });
  const before = schemaVersionAt({ cwd, ref: from });
  const after = schemaVersionAt({ cwd, ref: revision });
  // Oldest first, as the list of changes is.
  const messages = git(cwd, "log", "--reverse", "--format=%B", `${from}..${revision}`);
  return {
    previousTag: from,
    schema: after > before ? { from: before, to: after } : null,
    setup: setupWarnings(messages),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const args = process.argv.slice(2);
  const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  const revision = option("revision");
  const tag = option("tag");
  const out = option("out");
  if (!revision || !tag || !out) {
    console.error("usage: release-warnings.mjs --revision <sha> --tag <tag> --out <file>");
    process.exit(2);
  }
  const warnings = releaseWarnings({ revision, tag });
  writeFileSync(resolve(out), JSON.stringify(warnings, null, 2) + "\n");
  const { previousTag: from, schema, setup } = warnings;
  if (!from) console.log("No release before this one, so nothing to warn about.");
  else {
    console.log(`Since ${from}:`);
    console.log(
      schema
        ? `  the database moves from version ${schema.from} to ${schema.to}`
        : "  the database stays at its version",
    );
    for (const line of setup) console.log(`  before you update: ${line}`);
  }
}
