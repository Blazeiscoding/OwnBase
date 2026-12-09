// The key for the Electron and electron-builder download caches: the runner's
// system and architecture, then the two versions those downloads belong to.
// A lockfile change that leaves both alone keeps the cache. Keyed on the whole
// lockfile, every dependency bump saved another 0.3–1.1 GB copy with the old
// downloads carried into it. The versions are joined by "_" so they form one
// segment, which the cache clean-up (clean-caches.mjs) treats as the part
// that changes, and it keeps only the newest entry per system.
//
// Writes `key=...` to $GITHUB_OUTPUT when set, and prints the key.
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The versions of electron and app-builder-lib (whose tools electron-builder downloads) in a pnpm lockfile. */
export function lockedVersions(lockfile) {
  const find = (name) => {
    const match = lockfile.match(new RegExp(`^  '?${name}@(\\d[^:(']*)`, "m"));
    if (!match) throw new Error(`${name} is not in the lockfile`);
    return match[1];
  };
  return { electron: find("electron"), builder: find("app-builder-lib") };
}

export function electronCacheKey(lockfile, os, arch) {
  const { electron, builder } = lockedVersions(lockfile);
  return `electron-${os}-${arch}-${electron}_${builder}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const key = electronCacheKey(
    readFileSync(`${root}/pnpm-lock.yaml`, "utf8"),
    process.env.RUNNER_OS ?? process.platform,
    process.env.RUNNER_ARCH ?? process.arch,
  );
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\n`);
  console.log(key);
}
