#!/usr/bin/env node
// Functions over 150 lines, blank lines and comments not counted. A long one
// is a warning and never fails anything: some are long for a reason (a
// feature's routes, a table), and splitting one is a decision.
//
//   pnpm lint:long                            every one, longest first
//   node scripts/long-functions.mjs --since HEAD^1
//     only those the commits since then made or lengthened, which the lint
//     job runs on a pull request, as warnings beside the function
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MAX = 150;
/** A long function a few lines longer is not worth a warning. */
const GROWTH = 10;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
/** The app's own code: a test file's describe is one long function by design. */
const SOURCE = /^(?:packages|apps|ee)\/.*\/src\/.*\.tsx?$|^ee\/src\/.*\.ts$/;

const git = (...args) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });

/** The long functions under `dir`: file from `dir`, name, line and length. */
function longFunctions(dir, paths) {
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
    const run = spawnSync(process.execPath, [oxlint, "-c", config, "-f", "json", ...paths], {
      cwd: dir,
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
      const file = relative(dir, join(dir, d.filename)).replace(/\\/g, "/");
      return { file, name, line: d.labels[0].span.line, lines: Number(lines) };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Those of `now` that are new or longer by `GROWTH` lines than the function of
 * the same file and name in `before`, which holds only functions over the limit.
 * Unnamed ones share a name, so they are held against the file's longest.
 */
function grown(now, before) {
  const was = new Map();
  for (const f of before) {
    const key = `${f.file} ${f.name}`;
    was.set(key, Math.max(f.lines, was.get(key) ?? 0));
  }
  return now
    .map((f) => ({ ...f, was: was.get(`${f.file} ${f.name}`) ?? null }))
    .filter((f) => f.was === null || f.lines >= f.was + GROWTH);
}

/** `files` as they were at `commit`, in a folder of their own. */
function longFunctionsAt(commit, files) {
  const dir = mkdtempSync(join(tmpdir(), "long-functions-before-"));
  try {
    const existed = git("ls-tree", "-r", "--name-only", "-z", commit, "--", ...files);
    const paths = existed.split("\0").filter(Boolean);
    if (!paths.length) return [];
    for (const path of paths) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), git("show", `${commit}:${path}`));
    }
    return longFunctions(dir, paths);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const at = process.argv.indexOf("--since");
if (at < 0) {
  const files = git("ls-files", "-z")
    .split("\0")
    .filter((path) => SOURCE.test(path));
  const all = longFunctions(ROOT, files).sort((a, b) => b.lines - a.lines);
  for (const f of all)
    console.log(`${String(f.lines).padStart(5)}  ${f.name}  ${f.file}:${f.line}`);
  console.log(`${all.length} functions over ${MAX} lines.`);
} else {
  const since = process.argv[at + 1];
  const files = git("diff", "--name-only", "--diff-filter=d", "-z", since, "HEAD")
    .split("\0")
    .filter((path) => SOURCE.test(path));
  const longer = files.length
    ? grown(longFunctions(ROOT, files), longFunctionsAt(since, files))
    : [];
  for (const f of longer) {
    const change =
      f.was === null ? `is ${f.lines} lines long` : `grew from ${f.was} to ${f.lines} lines`;
    const where = process.env.GITHUB_ACTIONS ? `::warning file=${f.file},line=${f.line}::` : "";
    console.log(`${where}${f.name} (${f.file}) ${change}; over ${MAX}, consider splitting it.`);
  }
  if (!longer.length)
    console.log(`No function over ${MAX} lines was added or grew by ${GROWTH} lines.`);
}
