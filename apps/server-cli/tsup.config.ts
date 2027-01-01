import { writeFileSync } from "node:fs";
import { defineConfig } from "tsup";
import { ARTIFACTS, buildIdentity } from "../../scripts/build-identity.mjs";

// Which source this build is (IMP-08): the server reports it, and
// dist/build.json lets tests refuse a bundle older than the checkout.
const identity = buildIdentity(ARTIFACTS.server.inputs);

/**
 * Bundle the whole server (deps included) into one runnable file — zero-install
 * deploys. Built from ee/'s entry (P6), so the file carries the Enterprise
 * edition too; without a license it runs as the free one.
 *
 * Not minified. That would halve the file (5.6 to 2.8 MB) but start it no
 * sooner, and an error in a host's log would point into lines as long as
 * 166,000 characters, readable only with a source map larger than the saving.
 */
export default defineConfig({
  entry: { "ownbase-server": "../../ee/src/main.ts" },
  format: "esm",
  platform: "node",
  target: "node24",
  noExternal: [/.*/],
  splitting: false,
  external: [/^node:/],
  banner: {
    js: [
      "#!/usr/bin/env node",
      // CJS deps bundled into ESM need a real require for node builtins.
      'import { createRequire as __createRequire } from "node:module";',
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
  define: {
    __OWNBASE_BUILD__: JSON.stringify(identity),
    // The Release workflow names the version it builds; only such a build
    // looks for a newer release (packages/server/src/releaseCheck.ts).
    __OWNBASE_RELEASE__: JSON.stringify(!!process.env.OWNBASE_VERSION),
  },
  // The list of files it bundled, from which scripts/postbuild.mjs writes the
  // SBOM and the license texts, and then deletes it.
  metafile: true,
  clean: true,
  async onSuccess() {
    writeFileSync("dist/build.json", JSON.stringify(identity, null, 2) + "\n");
  },
});
