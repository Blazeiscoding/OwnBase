// A build plugin for the clients (apps/web, the desktop renderer). It writes
// entry-modules.json at the app's root, beside dist/ and out/ rather than in
// them, so it ships nowhere: the files every visit downloads (the page's
// entry script and the chunks it imports statically) and roughly how many of
// their bytes each module takes. scripts/check-web-bundle.mjs prints the
// largest modules from it and, given main's copy, what changed, so a change
// that grows the entry names what grew.
import { writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { ROOT } from "./build-identity.mjs";

export const REPORT = "entry-modules.json";

/**
 * How each module is minified on its own. Unused code is kept, since a
 * module's exports look unused alone, and top-level names are shortened as
 * the bundle's are. Over the browser client's entry the estimates add up to
 * about 5% more than the files (784 kB for 747 kB, December 2026).
 */
const ESTIMATE = { module: true, compress: { unused: false }, mangle: { toplevel: true } };

/**
 * A module's name in the report: its path from the repository's root, or for
 * a dependency the path inside its package, without the version pnpm's
 * folders carry, so a name stays the same from one build to the next.
 * @param {string} id the bundler's id for the module
 * @param {string} [root] the repository's root
 */
export function moduleName(id, root = ROOT) {
  const path = id.replace(/^\0/, "").split(sep).join("/");
  const inPackage = path.lastIndexOf("/node_modules/");
  if (inPackage >= 0) return path.slice(inPackage + "/node_modules/".length);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) return path;
  return relative(root, path).split(sep).join("/");
}

/**
 * @param {{ file: string, revision: string, minify: (file: string, code: string, options: object) => { code: string } }} options
 *   `file` is where to write the report, `revision` the commit built, and
 *   `minify` Vite's minifySync, passed in because this file is outside the
 *   apps that depend on Vite.
 * @returns {import("vite").Plugin}
 */
export function entryReport({ file, revision, minify }) {
  return {
    name: "ownbase-entry-report",
    apply: "build",
    writeBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((output) => output.type === "chunk");
      const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
      const loaded = new Set();
      const visit = (chunk) => {
        if (loaded.has(chunk)) return;
        loaded.add(chunk);
        for (const name of chunk.imports) visit(byName.get(name));
      };
      for (const chunk of chunks)
        if (chunk.isEntry && chunk.facadeModuleId?.endsWith(".html")) visit(chunk);

      /** @type {Record<string, number>} */
      const files = {};
      /** @type {Record<string, number>} */
      const modules = {};
      for (const chunk of loaded) {
        files[chunk.fileName] = Buffer.byteLength(chunk.code);
        for (const [id, rendered] of Object.entries(chunk.modules)) {
          if (!rendered.code) continue;
          // Names a module shares with others (imports) stay long alone, so
          // this is a little more than its share of the minified file.
          const bytes = Buffer.byteLength(minify("module.js", rendered.code, ESTIMATE).code);
          const name = moduleName(id);
          modules[name] = (modules[name] ?? 0) + bytes;
        }
      }
      const sorted = Object.fromEntries(Object.entries(modules).sort(([, a], [, b]) => b - a));
      writeFileSync(file, JSON.stringify({ revision, files, modules: sorted }, null, 2) + "\n");
    },
  };
}

/** How many modules each list names. */
const LISTED = 15;

const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const signed = (bytes) =>
  `${bytes > 0 ? "+" : bytes < 0 ? "-" : "±"}${Math.abs(bytes) < 1000 ? `${Math.abs(bytes)} B` : kB(Math.abs(bytes))}`;

/**
 * What to print about an entry beside its total: with `base`, the report of
 * main's last build, how much the entry changed and which modules did, the
 * most changed first; then the largest modules.
 * @param {{ files: Record<string, number>, modules: Record<string, number> }} report
 * @param {{ revision: string, files: Record<string, number>, modules: Record<string, number> } | null} base
 * @returns {string[]}
 */
export function describeEntry(report, base) {
  const lines = [];
  if (base) {
    const total = (files) => Object.values(files).reduce((sum, bytes) => sum + bytes, 0);
    const names = new Set([...Object.keys(report.modules), ...Object.keys(base.modules)]);
    const changes = [...names]
      .map((name) => ({
        name,
        before: base.modules[name],
        delta: (report.modules[name] ?? 0) - (base.modules[name] ?? 0),
      }))
      .filter((change) => change.delta !== 0)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const against = `${signed(total(report.files) - total(base.files))} against main at ${base.revision.slice(0, 8)}`;
    lines.push(
      changes.length === 0
        ? `  ${against}, and no module changed.`
        : `  ${against}. Modules that changed, each minified alone:`,
    );
    for (const { name, before, delta } of changes.slice(0, LISTED)) {
      const note =
        before === undefined ? " (new)" : report.modules[name] === undefined ? " (gone)" : "";
      lines.push(`    ${signed(delta).padStart(9)}  ${name}${note}`);
    }
    if (changes.length > LISTED) lines.push(`    and ${changes.length - LISTED} more modules`);
  }
  lines.push("  Largest modules, each minified alone:");
  for (const [name, bytes] of Object.entries(report.modules)
    .sort(([, a], [, b]) => b - a)
    .slice(0, LISTED))
    lines.push(`    ${kB(bytes).padStart(9)}  ${name}`);
  return lines;
}
