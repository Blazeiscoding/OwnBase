#!/usr/bin/env node
// Functions over 150 lines, blank lines and comments not counted. Those there
// already are listed in long-function-allowances.json, each with the length it
// may have: its own, rounded up to the next ten. No function may go over its
// allowance, a new long one has none, and an allowance goes down as its
// function does, so the list only shrinks.
//
//   pnpm lint:long            every one, longest first
//   pnpm lint:long --check    fails on one over its allowance, as CI does
//   pnpm lint:long --update   lowers and removes allowances, never raises one
//
// Some are long for a reason (a feature's routes, a table). Such a one gets its
// allowance by hand, where a reviewer sees it.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX = 150;
/** Allowances are whole tens, so a line or two more or less changes nothing. */
const STEP = 10;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWANCES = join(ROOT, "scripts/long-function-allowances.json");
/** The app's own code: a test file's describe is one long function by design. */
const SOURCE = /^(?:packages|apps|ee)\/.*\/src\/.*\.tsx?$|^ee\/src\/.*\.ts$/;

/** The long functions of the source: file, name, line and length. */
function longFunctions() {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter((path) => SOURCE.test(path));
  const scratch = mkdtempSync(join(tmpdir(), "long-functions-"));
  try {
    const config = join(scratch, "oxlint.json");
    const rule = ["warn", { max: MAX, skipBlankLines: true, skipComments: true }];
    writeFileSync(
      config,
      JSON.stringify({
        plugins: [],
        categories: { correctness: "off" },
        rules: { "max-lines-per-function": rule },
      }),
    );
    const oxlint = join(ROOT, "node_modules/oxlint/bin/oxlint");
    const run = spawnSync(process.execPath, [oxlint, "-c", config, "-f", "json", ...files], {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    if (run.error) throw run.error;
    // A file that does not parse is `pnpm lint`'s to report.
    const long = JSON.parse(run.stdout).diagnostics.filter((d) => d.code?.includes("max-lines"));
    return long.map((d) => {
      const [, name = "(unnamed)", lines] =
        /^The (?:.*?)(?:`([^`]+)` )?has too many lines \((\d+)\)/.exec(d.message) ?? [];
      if (!lines) throw new Error(`oxlint's message changed: ${d.message}`);
      const file = d.filename.replace(/\\/g, "/");
      return { file, name, line: d.labels[0].span.line, lines: Number(lines) };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The allowance a function of this length is due. */
const due = (lines) => Math.ceil(lines / STEP) * STEP;

/**
 * Holds the long functions against the allowances ({ file: { name: lines } }):
 * those `over` theirs or without one, and the allowances `lowered` to what is
 * there now. Functions of one name in a file share the longest's allowance.
 */
export function compare(functions, allowances) {
  const over = [];
  const lowered = {};
  let slack = 0;
  for (const f of functions) {
    const allowed = allowances[f.file]?.[f.name] ?? null;
    if (allowed === null || f.lines > allowed) over.push({ ...f, allowed });
  }
  for (const [file, names] of Object.entries(allowances))
    for (const [name, allowed] of Object.entries(names)) {
      const lengths = functions.filter((f) => f.file === file && f.name === name);
      const now = lengths.length ? due(Math.max(...lengths.map((f) => f.lines))) : 0;
      if (now < allowed) slack++;
      if (now) (lowered[file] ??= {})[name] = Math.min(now, allowed);
    }
  return { over, lowered, slack };
}

function main(option) {
  const functions = longFunctions().sort((a, b) => b.lines - a.lines);
  if (!option) {
    for (const f of functions)
      console.log(`${String(f.lines).padStart(5)}  ${f.name}  ${f.file}:${f.line}`);
    console.log(`${functions.length} functions over ${MAX} lines.`);
    return;
  }
  if (option !== "--check" && option !== "--update") throw new Error(`Unknown option ${option}`);

  const { over, lowered, slack } = compare(functions, JSON.parse(readFileSync(ALLOWANCES, "utf8")));
  for (const f of over) {
    const where = process.env.GITHUB_ACTIONS ? `::error file=${f.file},line=${f.line}::` : "";
    const why =
      f.allowed === null ? `over ${MAX}` : `over the ${f.allowed} it may have, so it grew`;
    console.log(
      `${where}${f.name} (${f.file}) is ${f.lines} lines long, ${why}. Split it, or if it ` +
        `belongs together set "${f.name}": ${due(f.lines)} for the file in scripts/long-function-allowances.json.`,
    );
  }
  if (option === "--update") writeFileSync(ALLOWANCES, JSON.stringify(lowered, null, 2) + "\n");
  else if (slack)
    console.log(
      `${slack === 1 ? "1 function is" : `${slack} functions are`} shorter than scripts/long-function-allowances.json allows. Run ` +
        "`pnpm lint:long --update` to lower it, and commit that.",
    );
  if (over.length || (option === "--check" && slack)) process.exitCode = 1;
  else console.log("No function is longer than it may be.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv[2]);
