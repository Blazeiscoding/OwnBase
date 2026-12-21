import { writeFileSync } from "node:fs";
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
        codeSplitting: { groups: [{ name: "index", tags: ["$initial"] }] },
      },
    },
  },
});
