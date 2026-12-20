// Fails when the script every visit to the client downloads grows past 750 kB,
// or its stylesheets past 150 kB, so an addition that crosses either is a
// decision rather than a warning scrolled past in a build log. Anything opened
// now and then belongs in a chunk of its own, loaded on first use. Also fails
// when joining a call would load zod, which no part of a call in the client uses.
//
//   node scripts/check-web-bundle.mjs [--base <dir>] [built client directory...]
//
// Defaults to the browser client; the desktop app's renderer is
// apps/desktop/out/renderer once it has been built. Beside each total it
// prints the entry's largest modules, from the entry-modules.json the build
// wrote at the app's root (scripts/entry-report.mjs). --base names a folder
// holding main's copies of those reports at the same paths (apps/web/...),
// which Checks restores from the Actions cache that Release fills on main;
// then it also prints what changed against main, and which modules did.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { REPORT, describeEntry } from "./entry-report.mjs";
import { staticImports } from "./static-imports.mjs";

/**
 * Bytes. Vite's 500 kB warning size left no room for features by October 2026,
 * when parsing cost about 0.02 ms a kB; this still fails an accidental jump like
 * the 125 kB of request schemas one import once brought in (#57). Raised from
 * 700 kB in November 2026 for React 19.3, which added about 30 kB. The Vite
 * configs warn at the same size.
 */
const ENTRY_LIMIT = 750_000;

/**
 * Bytes of the stylesheets the first screen waits for. They hold up the first
 * paint as the script does, and were not counted until December 2026, when
 * they were 133 kB; this leaves room for features but fails a jump like a
 * second copy of the Tailwind base.
 */
const CSS_LIMIT = 150_000;

/**
 * In the call code (client-core's huddle.ts) and nowhere else in the client:
 * it swaps a connection's track for another. A minifier keeps the name, as it
 * is the browser's.
 */
const CALL_CODE = /\.replaceTrack\(/;
/** The property zod keeps on every schema it builds, so only its own code names it. */
const ZOD = /\b_zod\b/;

const args = process.argv.slice(2);
const baseAt = args.indexOf("--base");
const base = baseAt >= 0 ? args.splice(baseAt, 2)[1] : null;
const dirs = args;
if (dirs.length === 0) dirs.push("apps/web/dist");

/** The report the build of `dir` wrote, at the root of its app: the nearest folder up with a package.json. */
function reportFor(dir) {
  let app = dir;
  while (!existsSync(join(app, "package.json")) && dirname(app) !== app) app = dirname(app);
  return join(app, REPORT);
}

/**
 * The lines about the entry's modules, or a note saying why there are none.
 * @param {string} dir the built client
 * @param {string[]} srcs the entry's files as the page names them
 */
function modulesOf(dir, srcs) {
  const file = reportFor(dir);
  if (!existsSync(file)) return [`  No ${file}, so no modules are listed.`];
  const report = JSON.parse(readFileSync(file, "utf8"));
  const names = srcs.map((src) => src.replace(/^\.?\//, "")).sort();
  if (names.join() !== Object.keys(report.files).sort().join())
    return [`  ${file} is from another build, so no modules are listed.`];
  const baseFile = base && join(base, relative(process.cwd(), file));
  const main = baseFile && existsSync(baseFile) ? JSON.parse(readFileSync(baseFile, "utf8")) : null;
  if (base && !main) console.log(`  No ${baseFile} to compare with.`);
  return describeEntry(report, main);
}

let failed = false;
for (const dir of dirs) {
  const html = readFileSync(join(dir, "index.html"), "utf8");
  const entries = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map(
    (match) => match[1],
  );
  if (entries.length === 0) {
    console.error(`${dir}: index.html loads no module script, so there is nothing to measure`);
    failed = true;
    continue;
  }
  // Chunks the entry imports statically download before it runs too. Vite
  // lists each of them as a modulepreload link, so they count against the
  // budget with it: a bundler that splits the entry up cannot hide its size.
  const preloads = [
    ...html.matchAll(/<link\b[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g),
  ].map((match) => match[1]);
  const srcs = [...entries, ...preloads];
  const files = srcs.map((src) => join(dir, src.replace(/^\.?\//, "")));
  const size = files.reduce((total, file) => total + statSync(file).size, 0);
  const named = preloads.length > 0 ? `${files[0]} and ${preloads.length} more` : files[0];
  const line = `${named}: ${(size / 1000).toFixed(1)} kB of ${ENTRY_LIMIT / 1000} kB`;
  if (size > ENTRY_LIMIT) {
    console.error(`Too large, ${line}. Load what is opened now and then on first use.`);
    failed = true;
  } else {
    console.log(line);
  }
  for (const detail of modulesOf(dir, srcs)) console.log(detail);

  const sheets = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/g)].map(
    (match) => join(dir, match[1].replace(/^\.?\//, "")),
  );
  const cssSize = sheets.reduce((total, file) => total + statSync(file).size, 0);
  const cssLine = `${sheets.length} stylesheet${sheets.length === 1 ? "" : "s"}: ${(cssSize / 1000).toFixed(1)} kB of ${CSS_LIMIT / 1000} kB`;
  if (cssSize > CSS_LIMIT) {
    console.error(`Too large, ${cssLine}. Style what is opened now and then in its own chunk.`);
    failed = true;
  } else {
    console.log(cssLine);
  }

  const assets = join(dir, "assets");
  const holding = (files, pattern) =>
    files.filter((file) => pattern.test(readFileSync(file, "utf8")));
  const scripts = readdirSync(assets)
    .filter((file) => file.endsWith(".js"))
    .map((file) => join(assets, file));
  const calls = holding(scripts, CALL_CODE);
  if (calls.length === 0 || holding(scripts, ZOD).length === 0) {
    console.error(`${dir}: no chunk looks like the call code or zod, so this cannot compare them`);
    failed = true;
  }
  for (const call of calls) {
    const zod = holding(staticImports(call).files, ZOD);
    if (zod.length === 0) continue;
    console.error(
      `Joining a call loads zod: ${basename(call)} imports ${zod.map((file) => basename(file)).join(", ")}. Import what it needs from a file with no schemas, as packages/protocol/src/callRules.ts is.`,
    );
    failed = true;
  }
}
if (failed) process.exit(1);
