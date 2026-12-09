import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BUILD_WINDOW_MS, family, plan } from "./clean-caches.mjs";
import { electronCacheKey, lockedVersions } from "./electron-cache-key.mjs";

const LOCK_A = "6d2b45756959739fef6ad4df93efed61afbc9d7133426cba76fd3d1ff2f5bede";
const LOCK_B = "eabf2d34d92822f5f33f84197dd9be91758b3feba2208cf345422b61dec9a8f9";
const SHA = "62548c7e4e00a90768ac881524435fd40e606009";

let id = 0;
function cache(ref, key, created, accessed = created) {
  return {
    id: ++id,
    ref,
    key,
    created_at: new Date(created).toISOString(),
    last_accessed_at: new Date(accessed).toISOString(),
    size_in_bytes: 1,
  };
}
const MAIN = "refs/heads/main";
const at = (minutes) => Date.UTC(2026, 11, 4, 12, 0) + minutes * 60_000;
const keys = (doomed) => doomed.map(({ cache }) => cache.key).sort();
const nothingOpen = { openPulls: new Set(), branches: new Set(["main"]) };

test("family drops a trailing hash or version pair, and nothing else", () => {
  assert.equal(family(`electron-Windows-X64-${LOCK_A}`), "electron-Windows-X64");
  assert.equal(family("electron-macOS-ARM64-45.3.4_26.18.0"), "electron-macOS-ARM64");
  assert.equal(family(`node-cache-Linux-x64-pnpm-${LOCK_A}`), "node-cache-Linux-x64-pnpm");
  assert.equal(family(`codeql-trap-1-2.27.6-javascript-${SHA}`), "codeql-trap-1-2.27.6-javascript");
  assert.equal(
    family(`turbo-Linux-X64-node-v24.22.3-${LOCK_A}-unit-ui-1-${SHA}`),
    `turbo-Linux-X64-node-v24.22.3-${LOCK_A}-unit-ui-1`,
  );
  assert.equal(family("docker.io--tonistiigi--binfmt-latest-linux-x64"), null);
  assert.equal(family("index-container-image-1-f921bd05#110"), null);
  assert.equal(family("buildkit-blob-1-sha256:05e1e088b14f6d5fdcff1efbaef5dea30e51a"), null);
});

test("a closed pull request's caches go, an open one's stay", () => {
  const caches = [
    cache("refs/pull/571/merge", `electron-Windows-X64-${LOCK_B}`, at(0)),
    cache("refs/pull/571/merge", `turbo-Linux-X64-node-v24.22.3-${LOCK_B}-checks-${SHA}`, at(0)),
    cache("refs/pull/572/head", "anything", at(0)),
    cache("refs/pull/573/merge", `electron-Windows-X64-${LOCK_B}`, at(0)),
  ];
  const doomed = plan(caches, { openPulls: new Set([573]), branches: new Set(["main"]) });
  assert.deepEqual(doomed.map(({ cache }) => cache.ref).sort(), [
    "refs/pull/571/merge",
    "refs/pull/571/merge",
    "refs/pull/572/head",
  ]);
  assert.match(doomed[0].reason, /#571 is closed/);
});

test("a deleted branch's caches go, a live branch's stay", () => {
  const caches = [
    cache("refs/heads/gone", "a", at(0)),
    cache("refs/heads/live", "b", at(0)),
    cache("refs/tags/v1", "c", at(0)),
  ];
  assert.deepEqual(
    keys(plan(caches, { openPulls: new Set(), branches: new Set(["main", "live"]) })),
    ["a"],
  );
});

test("on main only the newest entry of each name stays", () => {
  const caches = [
    cache(MAIN, `electron-macOS-${LOCK_A}`, at(0), at(300)),
    cache(MAIN, `electron-macOS-${LOCK_B}`, at(200)),
    cache(MAIN, "electron-macOS-ARM64-45.6.1_26.18.0", at(400)),
    cache(MAIN, `playwright-Linux-${LOCK_A}`, at(0)),
    cache(MAIN, `playwright-Linux-${LOCK_B}`, at(200)),
    cache(MAIN, `playwright-apt-Linux-${LOCK_B}`, at(200)),
    cache(MAIN, `codeql-trap-1-2.27.6-javascript-${SHA}`, at(0)),
    cache(MAIN, `codeql-trap-1-2.27.6-javascript-${"1".repeat(40)}`, at(10)),
    cache(MAIN, "docker.io--tonistiigi--binfmt-latest-linux-x64", at(0)),
  ];
  // The old-style macOS key has another name than the new one with its architecture, so both
  // lockfile generations of it go only by the newest-wins rule among themselves.
  assert.deepEqual(keys(plan(caches, nothingOpen)), [
    `codeql-trap-1-2.27.6-javascript-${SHA}`,
    `electron-macOS-${LOCK_A}`,
    `playwright-Linux-${LOCK_A}`,
  ]);
});

test("on main a BuildKit blob goes only when the latest image build did not use it", () => {
  const build = at(1000);
  const caches = [
    cache(MAIN, "index-container-image-1-f921bd05#110", at(0)),
    cache(MAIN, "index-container-image-1-f921bd05#113", build),
    cache(MAIN, "buildkit-blob-1-sha256:old-deps", at(-3000), at(500)),
    cache(MAIN, "buildkit-blob-1-sha256:per-commit", at(400)),
    cache(MAIN, "buildkit-blob-1-sha256:reused-deps", at(600), build - 60_000),
    cache(MAIN, "buildkit-blob-1-sha256:new", build - 120_000),
    cache(MAIN, "buildkit-blob-1-sha256:edge", at(0), build - BUILD_WINDOW_MS),
  ];
  assert.deepEqual(keys(plan(caches, nothingOpen)), [
    "buildkit-blob-1-sha256:old-deps",
    "buildkit-blob-1-sha256:per-commit",
  ]);
  // A pull request's blobs are not main's: they go with the pull request.
  assert.deepEqual(
    plan([cache("refs/pull/9/merge", "buildkit-blob-1-sha256:x", at(0))], {
      openPulls: new Set([9]),
      branches: new Set(),
    }),
    [],
  );
});

test("with no index on main no blob is judged", () => {
  assert.deepEqual(plan([cache(MAIN, "buildkit-blob-1-sha256:x", at(0))], nothingOpen), []);
});

test("the Electron cache key names both versions, as one segment the clean-up replaces", () => {
  const lock =
    "packages:\n\n  app-builder-lib@26.18.0:\n    resolution: {}\n\n  electron-builder@26.18.0:\n\n  electron@45.3.4:\n";
  assert.deepEqual(lockedVersions(lock), { electron: "45.3.4", builder: "26.18.0" });
  const key = electronCacheKey(lock, "Windows", "X64");
  assert.equal(key, "electron-Windows-X64-45.3.4_26.18.0");
  assert.equal(family(key), "electron-Windows-X64");
  assert.throws(() => lockedVersions("packages:\n"), /electron is not in the lockfile/);
});

test("the Electron cache key reads this repository's lockfile", () => {
  const lock = readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8");
  assert.match(
    electronCacheKey(lock, "Linux", "X64"),
    /^electron-Linux-X64-\d+\.\d+\.\d+_\d+\.\d+\.\d+$/,
  );
});
