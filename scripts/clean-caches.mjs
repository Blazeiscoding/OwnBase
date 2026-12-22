// Deletes the repository's Actions caches that nothing will restore again,
// so the total stays under GitHub's 10 GB limit. GitHub would otherwise keep
// each one for 7 days after its last use, and go over the limit first. It
// deleted entries oldest first, which included main's own caches. Run by
// cache-cleanup.yml after each run on main that saves caches, and daily.
//
// What goes:
// - A pull request's caches once it is closed or merged. Its later runs were
//   the only ones that could restore them.
// - A branch's caches once the branch is gone.
// - On main, every entry a newer one with the same name has replaced. The
//   name is the key without its last segment, when that segment is a hash
//   (a lockfile or commit) or a version pair (electron-cache-key.mjs). The
//   newest is the one runs restore. CodeQL's databases, about 250 MB for every
//   commit on main, end in a commit, a run and an attempt. A Turbo task cache's name is its system
//   and job alone: one saved under an older Node version or lockfile is one
//   no run will restore.
// - On main, every job's own Turbo task cache once there is one named "main",
//   which holds all jobs' tasks. A job's own would be restored before it.
// - BuildKit's entries (blobs and indexes), on any ref. The image builds no
//   longer read or write the Actions cache (.github/actions/container-image).
//
// Usage: GH_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/clean-caches.mjs [--dry-run]
import { fileURLToPath } from "node:url";

const HASH = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
const VERSIONS = /^[0-9][\w.-]*_[0-9][\w.-]*$/;
const BUILDKIT = /^(buildkit-blob-|index-container-image-)/;
// turbo-<os>-<arch>-node-<version>-<lockfile and turbo.json hash>-<job>, as
// .github/actions/setup/action.yml keys it.
const TURBO = /^(turbo-[^-]+-[^-]+)-node-[^-]+-[0-9a-f]{64}-(.+)$/;

// codeql-overlay-base-database-<...>-<CodeQL version>-<commit>-<run>-<attempt>.
// The CodeQL action restores the newest whose key starts with all before the
// commit (getCacheRestoreKeyPrefix in its src/overlay/caching.ts).
const CODEQL = /^(codeql-overlay-base-database-.+)-[0-9a-f]{40}-\d+-\d+$/;

/** The name entries replace one another under, or null for a key that is never replaced. */
export function family(key) {
  const database = key.match(CODEQL);
  if (database) return database[1];
  const cut = key.lastIndexOf("-");
  if (cut <= 0) return null;
  const last = key.slice(cut + 1);
  if (!HASH.test(last) && !VERSIONS.test(last)) return null;
  return key.slice(0, cut).replace(TURBO, "$1-$2");
}

/**
 * Which caches to delete, and why.
 * @param caches entries as the REST API lists them
 * @param openPulls numbers of the open pull requests
 * @param branches names of the branches that exist
 */
export function plan(caches, { openPulls, branches }) {
  const out = [];
  const drop = (cache, reason) => out.push({ cache, reason });
  const main = [];
  for (const cache of caches) {
    if (BUILDKIT.test(cache.key)) {
      drop(cache, "the image builds no longer use BuildKit's Actions cache");
      continue;
    }
    const pull = cache.ref.match(/^refs\/pull\/(\d+)\/(merge|head)$/);
    if (pull) {
      if (!openPulls.has(Number(pull[1]))) drop(cache, `pull request #${pull[1]} is closed`);
      continue;
    }
    const branch = cache.ref.match(/^refs\/heads\/(.+)$/);
    if (!branch) continue;
    if (branch[1] === "main") main.push(cache);
    else if (!branches.has(branch[1])) drop(cache, `branch ${branch[1]} is gone`);
  }

  const newest = new Map();
  for (const cache of main) {
    const name = family(cache.key);
    if (!name) continue;
    const kept = newest.get(name);
    if (!kept || Date.parse(cache.created_at) > Date.parse(kept.created_at))
      newest.set(name, cache);
  }
  for (const cache of main) {
    const name = family(cache.key);
    if (!name) continue;
    const everyJobs = name.replace(/^(turbo-[^-]+-[^-]+)-.+$/, "$1-main");
    const by = [name, everyJobs].map((one) => newest.get(one)).find((one) => one && one !== cache);
    if (by) drop(cache, `replaced by ${by.key}`);
  }
  return out;
}

async function api(path, init = {}) {
  const response = await fetch(`https://api.github.com/${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`);
  }
  return response.status === 204 || response.status === 404 ? null : response.json();
}

async function all(path, pick) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = pick(
      await api(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`),
    );
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(0)} MB`;

async function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !process.env.GH_TOKEN) throw new Error("Set GITHUB_REPOSITORY and GH_TOKEN");
  const dryRun = process.argv.includes("--dry-run");
  const [caches, pulls, branches] = await Promise.all([
    all(`repos/${repo}/actions/caches`, (body) => body.actions_caches),
    all(`repos/${repo}/pulls?state=open`, (body) => body),
    all(`repos/${repo}/branches`, (body) => body),
  ]);
  const total = caches.reduce((sum, cache) => sum + cache.size_in_bytes, 0);
  const doomed = plan(caches, {
    openPulls: new Set(pulls.map((pull) => pull.number)),
    branches: new Set(branches.map((branch) => branch.name)),
  });
  let freed = 0;
  for (const { cache, reason } of doomed) {
    if (!dryRun) await api(`repos/${repo}/actions/caches/${cache.id}`, { method: "DELETE" });
    freed += cache.size_in_bytes;
    console.log(
      `${dryRun ? "Would delete" : "Deleted"} ${megabytes(cache.size_in_bytes).padStart(7)}  ${cache.ref}  ${cache.key}  (${reason})`,
    );
  }
  console.log(
    `${caches.length} caches, ${megabytes(total)}; ${dryRun ? "would delete" : "deleted"} ${doomed.length}, ${megabytes(freed)}; ${megabytes(total - freed)} left`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
