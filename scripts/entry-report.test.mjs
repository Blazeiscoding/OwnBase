import assert from "node:assert/strict";
import test from "node:test";
import { describeEntry, moduleName } from "./entry-report.mjs";

test("a module keeps its name when its dependency's version changes", () => {
  // Otherwise every dependency bump would list the package as gone and new.
  const name = (version) =>
    moduleName(
      `/repo/node_modules/.pnpm/react-dom@${version}_react@${version}/node_modules/react-dom/cjs/react-dom-client.production.js`,
      "/repo",
    );
  assert.equal(name("19.3.0"), "react-dom/cjs/react-dom-client.production.js");
  assert.equal(name("19.4.1"), name("19.3.0"));
  assert.equal(moduleName("/repo/packages/ui/src/App.tsx", "/repo"), "packages/ui/src/App.tsx");
  assert.equal(
    moduleName("\0vite/modulepreload-polyfill.js", "/repo"),
    "vite/modulepreload-polyfill.js",
  );
});

test("against main, the modules that changed come first, the most changed at the top", () => {
  const base = {
    revision: "0123456789abcdef0123456789abcdef01234567",
    files: { "assets/index-a.js": 700_000, "assets/runtime-a.js": 800 },
    modules: { "react-dom/client.js": 200_000, "ui/Sidebar.tsx": 30_000, "ui/old.ts": 400 },
  };
  const report = {
    files: { "assets/index-b.js": 703_200, "assets/runtime-a.js": 800 },
    modules: { "react-dom/client.js": 200_000, "ui/Sidebar.tsx": 30_150, "ui/Poll.tsx": 3_000 },
  };
  assert.deepEqual(describeEntry(report, base).slice(0, 4), [
    "  +3.2 kB against main at 01234567. Modules that changed, each minified alone:",
    "      +3.0 kB  ui/Poll.tsx (new)",
    "       -400 B  ui/old.ts (gone)",
    "       +150 B  ui/Sidebar.tsx",
  ]);
});
