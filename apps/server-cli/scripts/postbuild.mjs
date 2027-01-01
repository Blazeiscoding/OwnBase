// 1) Restore the `node:` prefix tsup strips from externalized builtins
//    (https://github.com/egoist/tsup/issues — bare "sqlite" is not resolvable).
// 2) Ship the browser client next to the bundled server so it serves it at /.
// 3) Write what the bundle holds from npm, and those packages' licenses,
//    beside it (third-party.mjs).
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { builtinModules } from "node:module";
import { bundledPackages, cycloneDx, licenseFile, withoutLicenseText } from "./third-party.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const bundle = join(here, "../dist/ownbase-server.js");

let src = readFileSync(bundle, "utf8");
// Prefix-only builtins (sqlite, test, sea) are missing from builtinModules.
for (const mod of [...builtinModules, "sqlite", "sea", "test"]) {
  src = src.replaceAll(`from "${mod}"`, `from "node:${mod}"`);
  src = src.replaceAll(`require("${mod}")`, `require("node:${mod}")`);
}
writeFileSync(bundle, src);
console.log("normalized node: builtin imports");

const webDist = join(here, "../../web/dist");
const target = join(here, "../dist/web");
if (existsSync(webDist)) {
  cpSync(webDist, target, { recursive: true });
  console.log("bundled web client into dist/web");
} else {
  console.warn("apps/web/dist not found — build @ownbase/web first for the browser client");
}

const dist = join(here, "../dist");
const metafilePath = join(dist, "metafile-esm.json");
const packages = bundledPackages(JSON.parse(readFileSync(metafilePath, "utf8")), join(here, ".."));
// Not shipped: it names every file of the build machine's checkout.
rmSync(metafilePath);
const missing = withoutLicenseText(packages);
if (missing.length) {
  console.error(
    `No license text for ${missing.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ")}.\n` +
      "Add the text the package names to apps/server-cli/licenses/<name>.txt (a scope's / as __).",
  );
  process.exit(1);
}
const app = {
  name: "ownbase-server",
  version: JSON.parse(readFileSync(join(dist, "build.json"), "utf8")).version,
  license: JSON.parse(readFileSync(join(here, "../package.json"), "utf8")).license,
};
writeFileSync(
  join(dist, "ownbase-server.cdx.json"),
  JSON.stringify(cycloneDx(packages, app), null, 2) + "\n",
);
writeFileSync(join(dist, "THIRD-PARTY-LICENSES.txt"), licenseFile(packages, app));
console.log(`listed ${packages.length} bundled packages and their licenses`);
