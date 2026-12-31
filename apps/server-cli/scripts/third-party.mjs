// What the bundled server holds from other people, for those who have to know.
//
// The server is one file with its npm dependencies inside it, so a scanner
// reading the image or the release download finds no node_modules and no
// package.json to tell it what is there, and the license texts those packages
// ask to be shipped with them were left behind. This reads the bundler's own
// list of the files it put in (esbuild's metafile) and writes, beside the
// bundle:
//
// - ownbase-server.cdx.json, a CycloneDX SBOM of every package in it, with
//   its name, version, purl and license, which Trivy and Syft read from an
//   image by that ending;
// - THIRD-PARTY-LICENSES.txt, the license text and any notice each of those
//   packages ships.
//
// A package with no license text of its own and none in ../licenses stops the
// build, since shipping it would be shipping it without its license.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * License texts for packages that ship none, by package name: each says where
 * the package names its license, since the text was not taken from it.
 */
const LICENSE_OVERRIDES = join(here, "../licenses");

/**
 * @typedef {{ file: string, text: string }} Text
 * @typedef {{ name: string, version: string, license?: string, licenseTexts: Text[], notices: Text[] }} Package
 * @typedef {{ name: string, version: string, license?: string }} App
 * @typedef {{ inputs: Record<string, unknown> }} Metafile
 */

const LICENSE_FILE = /^(licen[cs]e|copying)([.-].*)?$/i;
const NOTICE_FILE = /^notice([.-].*)?$/i;

/**
 * The folder of each npm package with a file in the bundle, from the
 * metafile's inputs, which are paths relative to `cwd`. Two versions of one
 * package are two folders. The project's own packages are not in a
 * node_modules folder, so they are left out.
 *
 * @param {Metafile} metafile
 * @param {string} cwd
 * @returns {string[]}
 */
function bundledPackageDirs(metafile, cwd) {
  const dirs = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const at = input.lastIndexOf("node_modules/");
    if (at === -1) continue;
    const rest = input.slice(at + "node_modules/".length).split("/");
    const parts = rest[0]?.startsWith("@") ? 2 : 1;
    if (rest.length <= parts) continue;
    dirs.add(resolve(cwd, input.slice(0, at), "node_modules", ...rest.slice(0, parts)));
  }
  return [...dirs];
}

/**
 * The license as package.json gives it, as one SPDX expression or name.
 *
 * @param {{ license?: string | { type?: string }, licenses?: ({ type?: string } | string)[] }} manifest
 * @returns {string | undefined}
 */
function licenseOf(manifest) {
  if (typeof manifest.license === "string") return manifest.license;
  if (manifest.license?.type) return manifest.license.type;
  // The old form, a list of { type, url }.
  if (Array.isArray(manifest.licenses))
    return manifest.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry.type))
      .join(" OR ");
  return undefined;
}

/**
 * @param {string} dir
 * @param {RegExp} pattern
 * @returns {Text[]}
 */
function textsIn(dir, pattern) {
  return readdirSync(dir)
    .filter((name) => pattern.test(name))
    .sort()
    .map((name) => ({ file: name, text: readFileSync(join(dir, name), "utf8").trim() }))
    .filter((entry) => entry.text);
}

/**
 * One package: its name, version, license and the texts it ships. The texts
 * come from its own LICENSE, LICENCE or COPYING files, or else from a file
 * named after it in `overrides`.
 *
 * @param {string} dir
 * @param {string} [overrides]
 * @returns {Package}
 */
function describePackage(dir, overrides = LICENSE_OVERRIDES) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  let licenseTexts = textsIn(dir, LICENSE_FILE);
  if (licenseTexts.length === 0) {
    const file = `${manifest.name.replace("/", "__")}.txt`;
    const override = join(overrides, file);
    if (existsSync(override))
      licenseTexts = [
        {
          file: `apps/server-cli/licenses/${file} (the package ships none)`,
          text: readFileSync(override, "utf8").trim(),
        },
      ];
  }
  return {
    name: manifest.name,
    version: manifest.version,
    license: licenseOf(manifest),
    licenseTexts,
    notices: textsIn(dir, NOTICE_FILE),
  };
}

/**
 * Every package in the bundle, by name and then version, each once.
 *
 * @param {Metafile} metafile
 * @param {string} cwd
 * @param {string} [overrides]
 * @returns {Package[]}
 */
export function bundledPackages(metafile, cwd, overrides = LICENSE_OVERRIDES) {
  const seen = new Map();
  for (const dir of bundledPackageDirs(metafile, cwd)) {
    const pkg = describePackage(dir, overrides);
    // pnpm can keep one version in two folders, for different peers.
    seen.set(`${pkg.name}@${pkg.version}`, pkg);
  }
  return [...seen.values()].sort(
    (a, b) => compare(a.name, b.name) || compare(a.version, b.version),
  );
}

/** @type {(a: string, b: string) => number} */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The package's purl (package-url.org), with a scope's @ escaped as the spec asks.
 *
 * @param {{ name: string, version: string }} pkg
 */
export function purl({ name, version }) {
  const path = name.startsWith("@") ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${path}@${encodeURIComponent(version)}`;
}

/**
 * A license as CycloneDX writes it: an SPDX id, an expression, or a name.
 *
 * @param {string | undefined} license
 */
function cycloneLicense(license) {
  if (!license) return [];
  if (/^[A-Za-z0-9.+-]+$/.test(license)) return [{ license: { id: license } }];
  if (/\s(AND|OR|WITH)\s/.test(license) || /^\(.*\)$/.test(license))
    return [{ expression: license }];
  return [{ license: { name: license } }];
}

/**
 * A CycloneDX 1.6 SBOM of `packages`, for the application `app`. It has no
 * serial number or time, so the same bundle always gives the same file, and
 * the image built twice from one commit stays the same image.
 *
 * @param {Package[]} packages
 * @param {App} app
 */
export function cycloneDx(packages, app) {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      tools: {
        components: [{ type: "application", name: "apps/server-cli/scripts/third-party.mjs" }],
      },
      component: {
        type: "application",
        "bom-ref": "ownbase-server",
        name: app.name,
        version: app.version,
        licenses: cycloneLicense(app.license),
      },
    },
    components: packages.map((pkg) => {
      const at = pkg.name.lastIndexOf("/");
      return {
        type: "library",
        "bom-ref": purl(pkg),
        ...(pkg.name.startsWith("@")
          ? { group: pkg.name.slice(0, at), name: pkg.name.slice(at + 1) }
          : { name: pkg.name }),
        version: pkg.version,
        purl: purl(pkg),
        licenses: cycloneLicense(pkg.license),
      };
    }),
  };
}

const RULE = "=".repeat(72);
const THIN = "-".repeat(72);

/**
 * Every package's license text and notices, one after another.
 *
 * @param {Package[]} packages
 * @param {App} app
 */
export function licenseFile(packages, app) {
  const head = [
    `Third-party software in ${app.name} ${app.version}`,
    [
      `The OwnBase server bundles these ${packages.length} npm packages into ownbase-server.js.`,
      "Each is listed with its version and license, followed by the license text",
      "and any notice it ships with. ownbase-server.cdx.json lists the same",
      "packages for scanners.",
    ].join("\n"),
  ];
  const sections = packages.map((pkg) => {
    const out = [`${RULE}\n${pkg.name} ${pkg.version} (${pkg.license ?? "no license named"})`];
    for (const { file, text } of [...pkg.licenseTexts, ...pkg.notices])
      out.push(`${THIN}\n${file}\n${THIN}`, text);
    return out.join("\n\n");
  });
  return `${[...head, ...sections].join("\n\n")}\n`;
}

/**
 * The packages a build may not ship: none of their own license text, nor one in overrides.
 *
 * @param {Package[]} packages
 */
export function withoutLicenseText(packages) {
  return packages.filter((pkg) => pkg.licenseTexts.length === 0);
}
