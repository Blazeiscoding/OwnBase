/**
 * Runs what Checks runs through Turbo, so that main's task cache holds every
 * one of those tasks for a new pull request's first run to replay. The
 * Release workflow's task-cache job runs it on main, over main's own last
 * cache: Turbo replays what a merge did not change and runs the rest.
 *
 *   node scripts/fill-task-cache.mjs [--list]
 *
 * The commands and their environment are read from ci.yml, since a task whose
 * arguments or declared variables differ has another hash, and a copy of
 * them here would go stale without a word. Afterwards the cache keeps only
 * the tasks of this commit; Turbo stores a task only when it succeeded.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const TURBO_COMMAND = /\b(turbo run|pnpm (build|typecheck)(?![:\w]))/;

/** The Turbo commands in ci.yml's text and the environment they share. */
export function checksCommands(yaml) {
  const commands = new Set();
  const workers = new Set();
  for (const line of yaml.split(/\r?\n/)) {
    const text = line.trim();
    if (text.startsWith("#")) continue;
    const limit = text.match(/^VITEST_MAX_WORKERS: "?(\d+)"?$/);
    if (limit) workers.add(limit[1]);
    if (!TURBO_COMMAND.test(text)) continue;
    const command = text.match(/^(?:- )?run: (pnpm [^"'>|&;$]+)$/);
    if (!command)
      throw new Error(`ci.yml runs Turbo in a way this cannot read, on one plain line: ${text}`);
    commands.add(command[1]);
  }
  if (commands.size === 0) throw new Error("ci.yml has no Turbo commands");
  if (workers.size !== 1)
    throw new Error(`ci.yml sets VITEST_MAX_WORKERS to ${workers.size} values, not one`);
  return { commands: [...commands], env: { VITEST_MAX_WORKERS: [...workers][0] } };
}

/** Which of `files` belong to no task in `hashes`, and which hashes have no file. */
export function sortCache(files, hashes) {
  const of = (file) => file.match(/^[0-9a-f]{16}/)?.[0];
  const kept = new Set(files.map(of));
  return {
    unused: files.filter((file) => !hashes.has(of(file))),
    missing: [...hashes].filter((hash) => !kept.has(hash)),
  };
}

function fill() {
  const { commands, env } = checksCommands(
    readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"),
  );
  if (process.argv.includes("--list")) return console.log(commands.join("\n"));
  const cache = resolve(root, process.env.TURBO_CACHE_DIR ?? ".turbo/cache");
  const runs = join(root, ".turbo/runs");
  rmSync(runs, { recursive: true, force: true });
  const failed = [];
  for (const command of commands) {
    console.log(`::group::${command}`);
    const { status } = spawnSync(command, {
      cwd: root,
      shell: true,
      stdio: "inherit",
      env: { ...process.env, ...env, TURBO_CACHE_DIR: cache, TURBO_RUN_SUMMARY: "true" },
    });
    console.log("::endgroup::");
    if (status !== 0) failed.push(command);
  }
  const tasks = readdirSync(runs)
    .flatMap((file) => JSON.parse(readFileSync(join(runs, file), "utf8")).tasks)
    .filter((task) => task.command !== "<NONEXISTENT>");
  const passed = new Set(
    tasks.filter((task) => task.execution?.exitCode === 0).map((task) => task.hash),
  );
  const { unused, missing } = sortCache(existsSync(cache) ? readdirSync(cache) : [], passed);
  for (const file of unused) rmSync(join(cache, file), { recursive: true });
  const replayed = tasks.filter((task) => task.cache.status === "HIT").length;
  console.log(
    `${passed.size} tasks in the cache; ${replayed} of ${tasks.length} runs replayed; ${unused.length} old files removed`,
  );
  if (failed.length > 0) throw new Error(`failed, and not cached: ${failed.join("; ")}`);
  if (missing.length > 0)
    throw new Error(`${missing.length} tasks passed but are not in the cache`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    fill();
  } catch (error) {
    console.error(`::error::${String(error?.message ?? error).replace(/\s+/g, " ")}`);
    process.exit(1);
  }
}
