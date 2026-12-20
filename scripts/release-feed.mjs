/**
 * The update feed installed apps read, dl.ownbase.site/latest.json, and its
 * Ed25519 signature, latest.json.sig, which apps/desktop/src/main/updateFeed.ts
 * checks with the public keys in apps/desktop/src/main/updateKey.ts.
 *
 *   node scripts/release-feed.mjs write <dir> --tag <tag>
 *   node scripts/release-feed.mjs sign <latest.json> --out <sig> --keys <updateKey.ts>
 *
 * `write` lists every file SHA256SUMS in <dir> names, and SHA256SUMS, each
 * under the name GitHub gives it (dots for spaces) with its URL on
 * dl.ownbase.site, size and SHA-512 (base64, as electron-builder's feeds give
 * it), into <dir>/feed/latest.json. The JSON is canonical (keys sorted, no
 * spaces), so writing it twice gives the same bytes. Folders in <dir> are not
 * release files, so the feed there is never counted as one.
 *
 * `sign` signs those bytes with the PEM private key in $UPDATE_SIGNING_KEY and
 * writes the signature, in base64, to <sig>. Without the key it signs nothing
 * and says so: apps then take the feed unsigned (stage 1). Before writing, it
 * checks the signature with the keys in updateKey.ts, the file the app is
 * built from at this commit, and refuses a signature none of them accepts,
 * since every install would then refuse the update. While updateKey.ts has no
 * key yet nothing checks the signature, so it signs and says that too.
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** An Ed25519 public key's SPKI DER in base64: a fixed 16-character header, then the key. */
const PUBLIC_KEY = /MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=/g;

/** JSON with every object's keys sorted and no spaces: one text for one value. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** latest.json for the release in <dir>, as an object. */
export function feedDocument(dir, tag) {
  const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8");
  const names = sums
    .split("\n")
    .filter(Boolean)
    .map((line) => line.replace(/^[0-9a-f]{64} {2}/, ""));
  names.push("SHA256SUMS");
  const files = {};
  for (const name of names) {
    const path = join(dir, name);
    const key = name.replaceAll(" ", ".");
    files[key] = {
      url: `https://dl.ownbase.site/${tag}/${encodeURIComponent(key)}`,
      size: statSync(path).size,
      sha512: createHash("sha512").update(readFileSync(path)).digest("base64"),
    };
  }
  return { tag, files };
}

/** The public keys written in a source file (updateKey.ts) or a built bundle. */
export function shippedKeys(text) {
  return [...new Set(text.match(PUBLIC_KEY) ?? [])].map((value) =>
    createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" }),
  );
}

/**
 * The signature of `data` in base64, or an error when it is not one of
 * `keys`' (any, when there are none yet).
 */
export function signFeed(data, privatePem, keys) {
  const signature = sign(null, data, createPrivateKey(privatePem));
  if (keys.length > 0 && !keys.some((key) => verify(null, data, key, signature)))
    throw new Error(
      "UPDATE_SIGNING_KEY is not the private half of any key in updateKey.ts, so every install would refuse this update.",
    );
  return signature.toString("base64");
}

const main = import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
const [command, target, ...rest] = process.argv.slice(2);
const option = (name) => {
  const at = rest.indexOf(`--${name}`);
  return at === -1 ? undefined : rest[at + 1];
};

if (main && command === "write") {
  const tag = option("tag");
  if (!target || !tag) {
    console.error("usage: release-feed.mjs write <dir> --tag <tag>");
    process.exit(2);
  }
  const out = join(resolve(target), "feed", "latest.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, canonicalJson(feedDocument(resolve(target), tag)));
  console.log(`Wrote ${out}`);
} else if (main && command === "sign") {
  const out = option("out");
  const keysPath = option("keys");
  if (!target || !out || !keysPath) {
    console.error("usage: release-feed.mjs sign <latest.json> --out <sig> --keys <updateKey.ts>");
    process.exit(2);
  }
  const privatePem = process.env.UPDATE_SIGNING_KEY;
  if (!privatePem) {
    console.log(
      "::notice::No UPDATE_SIGNING_KEY in the release environment, so latest.json goes out unsigned and apps take it as before.",
    );
    process.exit(0);
  }
  const keys = shippedKeys(readFileSync(resolve(keysPath), "utf8"));
  if (keys.length === 0)
    console.log(
      "::notice::updateKey.ts has no key yet, so latest.json is signed but no app checks it.",
    );
  try {
    const signature = signFeed(readFileSync(resolve(target)), privatePem, keys);
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), signature);
    console.log(`Signed ${target} into ${out}`);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
} else if (main) {
  console.error("usage: release-feed.mjs write|sign …");
  process.exit(2);
}
