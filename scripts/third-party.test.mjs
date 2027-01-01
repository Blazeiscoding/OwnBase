import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  bundledPackages,
  cycloneDx,
  licenseFile,
  purl,
  withoutLicenseText,
} from "../apps/server-cli/scripts/third-party.mjs";

const APP = { name: "ownbase-server", version: "1.2.3", license: "MIT AND LicenseRef-Test" };

/**
 * A build folder beside a pnpm node_modules holding `packages`, each a
 * name, version, license and files, and a metafile naming one file of each,
 * as esbuild writes it relative to the build folder.
 */
function fixture(packages) {
  const root = mkdtempSync(join(tmpdir(), "third-party-"));
  const put = (path, body) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  const inputs = { "../packages/server/src/index.ts": {} };
  for (const { name, version, license, files = {}, folder = `${name}@${version}` } of packages) {
    const dir = `node_modules/.pnpm/${folder.replace("/", "+")}/node_modules/${name}`;
    put(`${dir}/package.json`, JSON.stringify({ name, version, license }));
    put(`${dir}/lib/index.js`, "module.exports = 1;\n");
    for (const [file, text] of Object.entries(files)) put(`${dir}/${file}`, text);
    inputs[`../${dir}/lib/index.js`] = {};
    // A second file of the same package, which must not count it twice.
    inputs[`../${dir}/package.json`] = {};
  }
  put("licenses/.keep", "");
  return { root, build: join(root, "build"), overrides: join(root, "licenses"), put, inputs };
}

test("lists each bundled package once, with its license text, and leaves out the project's own", () => {
  const { root, build, overrides, inputs } = fixture([
    { name: "fastify", version: "5.0.0", license: "MIT", files: { LICENSE: "MIT text\n" } },
    { name: "@fastify/error", version: "4.2.1", license: "MIT", files: { LICENSE: "a" } },
    { name: "@fastify/error", version: "4.3.0", license: "MIT", files: { LICENSE: "b" } },
    {
      name: "glob",
      version: "14.0.0",
      license: "BlueOak-1.0.0",
      files: { "LICENSE.md": "Blue Oak\n", NOTICE: "A notice\n" },
    },
    // One version kept in a second folder, for other peers.
    {
      name: "fastify",
      version: "5.0.0",
      license: "MIT",
      folder: "fastify@5.0.0_peer",
      files: { LICENSE: "MIT text\n" },
    },
  ]);
  try {
    const packages = bundledPackages({ inputs }, build, overrides);
    assert.deepEqual(
      packages.map((pkg) => `${pkg.name}@${pkg.version}`),
      ["@fastify/error@4.2.1", "@fastify/error@4.3.0", "fastify@5.0.0", "glob@14.0.0"],
    );
    assert.deepEqual(withoutLicenseText(packages), []);
    const glob = packages.find((pkg) => pkg.name === "glob");
    assert.deepEqual(glob.licenseTexts, [{ file: "LICENSE.md", text: "Blue Oak" }]);
    assert.deepEqual(glob.notices, [{ file: "NOTICE", text: "A notice" }]);

    const text = licenseFile(packages, APP);
    assert.match(text, /bundles these 4 npm packages/);
    assert.match(text, /=\nglob 14\.0\.0 \(BlueOak-1\.0\.0\)\n\n-+\nLICENSE\.md\n-+\n\nBlue Oak\n/);
    assert.match(text, /\nA notice\n/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("finds a package with no license text, unless one is kept for it", () => {
  const { root, build, overrides, inputs, put } = fixture([
    { name: "abstract-logging", version: "2.0.1", license: "MIT", files: { "Readme.md": "MIT" } },
    { name: "@scope/bare", version: "1.0.0", license: "ISC" },
  ]);
  try {
    const missing = () =>
      withoutLicenseText(bundledPackages({ inputs }, build, overrides)).map((pkg) => pkg.name);
    assert.deepEqual(missing(), ["@scope/bare", "abstract-logging"]);
    put("licenses/abstract-logging.txt", "The MIT License\n");
    put("licenses/@scope__bare.txt", "ISC License\n");
    assert.deepEqual(missing(), []);
    const kept = bundledPackages({ inputs }, build, overrides).find(
      (pkg) => pkg.name === "abstract-logging",
    );
    assert.equal(kept.licenseTexts[0].text, "The MIT License");
    assert.match(kept.licenseTexts[0].file, /licenses\/abstract-logging\.txt/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("writes a CycloneDX SBOM a scanner can match, the same every time", () => {
  const packages = [
    { name: "@fastify/error", version: "4.3.0", license: "MIT" },
    { name: "fast-uri", version: "3.1.9", license: "BSD-3-Clause" },
    { name: "dual", version: "1.0.0", license: "(MIT OR Apache-2.0)" },
    { name: "odd", version: "1.0.0", license: "SEE LICENSE IN LICENSE.txt" },
  ].map((pkg) => ({ ...pkg, licenseTexts: [], notices: [] }));
  const bom = cycloneDx(packages, APP);
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.6");
  assert.deepEqual(bom.metadata.component.licenses, [{ expression: "MIT AND LicenseRef-Test" }]);
  assert.deepEqual(bom.components[0], {
    type: "library",
    "bom-ref": "pkg:npm/%40fastify/error@4.3.0",
    group: "@fastify",
    name: "error",
    version: "4.3.0",
    purl: "pkg:npm/%40fastify/error@4.3.0",
    licenses: [{ license: { id: "MIT" } }],
  });
  assert.equal(bom.components[1].purl, "pkg:npm/fast-uri@3.1.9");
  assert.deepEqual(bom.components[2].licenses, [{ expression: "(MIT OR Apache-2.0)" }]);
  assert.deepEqual(bom.components[3].licenses, [
    { license: { name: "SEE LICENSE IN LICENSE.txt" } },
  ]);
  assert.equal(purl({ name: "x", version: "1.0.0-alpha+b" }), "pkg:npm/x@1.0.0-alpha%2Bb");
  assert.deepEqual(cycloneDx(packages, APP), bom);
  assert.ok(!("serialNumber" in bom) && !("timestamp" in bom.metadata));
});
