/**
 * Makes an Ed25519 key pair for signing the desktop update feed (see the
 * "Signed updates" part of docs/DEPLOYMENT.md).
 *
 *   node scripts/make-update-key.mjs <private-key.pem> [--backup]
 *
 * Writes the private key, as PKCS#8 PEM, to the path given: never over a file
 * that exists, and never inside this repository, so it cannot be committed.
 * Prints the lines to paste into apps/desktop/src/main/updateKey.ts and, for
 * the main key, the gh commands that make the `release` environment (main
 * branch only) and store the private key there as UPDATE_SIGNING_KEY. With
 * --backup it prints the backup line instead: that private key is kept
 * offline and goes nowhere until the main key is lost.
 */
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY = "Blazeiscoding/OwnBase";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const backup = args.includes("--backup");
const target = args.find((arg) => !arg.startsWith("--"));

if (!target) {
  console.error("usage: node scripts/make-update-key.mjs <private-key.pem> [--backup]");
  process.exit(2);
}
const path = resolve(target);
const inside = relative(root, path);
if (!inside.startsWith("..") && !isAbsolute(inside)) {
  console.error(`Refusing to write a private key inside the repository (${path}).`);
  process.exit(1);
}

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
try {
  // "wx" fails when the file exists, so a key is never replaced by mistake.
  writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), {
    flag: "wx",
    mode: 0o600,
  });
} catch (error) {
  console.error(
    error?.code === "EEXIST"
      ? `Refusing to overwrite ${path}: it may be a key in use.`
      : `Could not write ${path}: ${error instanceof Error ? error.message : error}`,
  );
  process.exit(1);
}

const spki = publicKey.export({ format: "der", type: "spki" }).toString("base64");
const constant = backup ? "UPDATE_KEY_BACKUP" : "UPDATE_KEY_MAIN";
const windows = process.platform === "win32";
const lines = [
  `Private key written to ${path}. Keep it out of the repository and back it up offline.`,
  "",
  `Paste these two lines into apps/desktop/src/main/updateKey.ts, over the ${constant} line:`,
  "",
  // The formatter's shape for it, so the format check passes as pasted.
  `export const ${constant}: string =\n  "${spki}";`,
  "",
];
if (backup) {
  lines.push(
    "This is the backup key: do not store it in GitHub. It signs nothing until the main key is lost,",
    "then it becomes the UPDATE_SIGNING_KEY secret (the commands this script prints for a main key).",
  );
} else {
  lines.push(
    "Then make the release environment, limited to main, and store the private key in it:",
    "",
    `gh api --method PUT repos/${REPOSITORY}/environments/release -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"`,
    `gh api --method POST repos/${REPOSITORY}/environments/release/deployment-branch-policies -f name=main -f type=branch`,
    windows
      ? `Get-Content -Raw "${path}" | gh secret set UPDATE_SIGNING_KEY --env release --repo ${REPOSITORY}`
      : `gh secret set UPDATE_SIGNING_KEY --env release --repo ${REPOSITORY} < "${path}"`,
    "",
    "Make the backup key too, and keep it offline: node scripts/make-update-key.mjs <path> --backup",
  );
}
console.log(lines.join("\n"));
