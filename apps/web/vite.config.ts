import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, minifySync, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { precompress } from "./precompress";
import { clientEndpoints } from "../../packages/protocol/build/clientEndpoints.mjs";
import { ARTIFACTS, buildIdentity } from "../../scripts/build-identity.mjs";
import { REPORT, entryReport } from "../../scripts/entry-report.mjs";

// Which source this build is (IMP-08): shown in diagnostics, and written
// beside the build so tests can refuse a client older than the checkout.
const identity = buildIdentity(ARTIFACTS.web.inputs);
const stampBuild: Plugin = {
  name: "ownbase-build-identity",
  apply: "build",
  writeBundle(options) {
    writeFileSync(join(options.dir!, "build.json"), JSON.stringify(identity, null, 2) + "\n");
  },
};

/**
 * Gives first-paint.js a name with its hash in it, as every other script has.
 * The page waits for it before anything else, and under its plain name the
 * browser asked the server whether it had changed on every open: a round trip
 * with nothing on screen.
 */
const FIRST_PAINT = readFileSync(join(import.meta.dirname, "public/first-paint.js"));
const hashedFirstPaint = `assets/first-paint-${createHash("sha256")
  .update(FIRST_PAINT)
  .digest("hex")
  .slice(0, 8)}.js`;
const hashFirstPaint: Plugin = {
  name: "ownbase-hash-first-paint",
  apply: "build",
  buildStart() {
    this.emitFile({ type: "asset", fileName: hashedFirstPaint, source: FIRST_PAINT });
  },
  transformIndexHtml(html) {
    const page = html.replace('src="/first-paint.js"', `src="/${hashedFirstPaint}"`);
    if (page === html) throw new Error("index.html no longer loads /first-paint.js");
    return page;
  },
};

/** React and what it brings, as pnpm lays them out under node_modules. */
const REACT = /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/;

export default defineConfig({
  define: {
    __OWNBASE_BUILD__: JSON.stringify(identity),
    // Which app packages/ui is built into (packages/ui/src/lib/surface.ts).
    __OWNBASE_SURFACE__: JSON.stringify("web"),
  },
  // The call noise filter's model is bundled into its chunk as a data URL
  // (`?inline`), which Vite does for assets it knows; WebAssembly is not one.
  assetsInclude: ["**/*.wasm"],
  plugins: [
    react(),
    tailwindcss(),
    clientEndpoints(),
    stampBuild,
    hashFirstPaint,
    // What each module adds to the entry, for scripts/check-web-bundle.mjs.
    entryReport({
      file: join(import.meta.dirname, REPORT),
      revision: identity.revision,
      minify: minifySync,
    }),
    precompress(),
  ],
  build: {
    // kB, the entry budget scripts/check-web-bundle.mjs enforces.
    chunkSizeWarningLimit: 750,
    rolldownOptions: {
      output: {
        // Rolldown would otherwise put each module the first screen shares with
        // a lazy chunk into a file of its own (38 of them), where Rollup kept
        // them in the entry. The desktop renderer's config does the same.
        // React comes first, in a file of its own: it changes only when React
        // does, so a browser keeps it across updates of the app, which give
        // the entry a new name every time. The page preloads it with the
        // entry, and check-web-bundle counts both. The desktop app reads its
        // files from disk, so its renderer keeps React in the entry.
        codeSplitting: {
          groups: [
            { name: "react", test: REACT, priority: 1 },
            { name: "index", tags: ["$initial"] },
          ],
        },
      },
    },
  },
});
