/**
 * The update feed installed apps read, dl.ownbase.site/latest.json, and its
 * Ed25519 signature, latest.json.sig, which apps/desktop/src/main/updateFeed.ts
 * checks with the public keys in apps/desktop/src/main/updateKey.ts.
 *
 *   node scripts/release-feed.mjs newest-mac --keys <updateKey.ts> --out <mac.json>
 *   node scripts/release-feed.mjs write <dir> --tag <tag> [--without-mac <mac.json>]
 *   node scripts/release-feed.mjs sign <latest.json> --out <sig> --keys <updateKey.ts>
 *
 * `write` lists every file SHA256SUMS in <dir> names, and SHA256SUMS, each
 * under the name GitHub gives it (dots for spaces) with its URL on
 * dl.ownbase.site, size and SHA-512 (base64, as electron-builder's feeds give
 * it), into <dir>/feed/latest.json. The JSON is canonical (keys sorted, no
 * spaces), so writing it twice gives the same bytes. Folders in <dir> are not
 * release files, so the feed there is never counted as one.
 *
 * A release that went out without a Mac build (scripts/release-mac.mjs)
 * carries the newest one there is under `mac`, beside `tag` and `files`:
 * its tag, URL, size and SHA-512. Not in `files`, where installed apps refuse
 * anything outside the release's own folder; they skip a field they do not
 * know. `newest-mac` reads it from the latest.json now on dl.ownbase.site,
 * and fails when that cannot be read, or when the app has keys and its
 * signature is missing or wrong: `sign` would otherwise vouch for whatever
 * someone had put there. `write` refuses a release with no Mac build unless
 * --without-mac names that file.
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

const DOWNLOADS = "https://dl.ownbase.site";
/** Names the newest release to installed apps and the website. */
export const LATEST = `${DOWNLOADS}/latest.json`;
/** The Mac disk image's name. */
export const MAC_IMAGE = /^OwnBase-[^/]+-universal\.dmg$/;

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

/**
 * The newest Mac build a latest.json names, `{ tag, url, size, sha512 }`: the
 * release's own, or the one it carries. Throws when there is none, or when it
 * is not the disk image of its tag on dl.ownbase.site.
 */
export function newestMac(latest) {
  const own = Object.keys(latest?.files ?? {}).find((name) => MAC_IMAGE.test(name));
  const { tag, url, size, sha512 } = own
    ? { ...latest.files[own], tag: latest.tag }
    : (latest?.mac ?? {});
  if (
    !/^v\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/.test(tag) ||
    url !== `${DOWNLOADS}/${tag}/OwnBase-${tag.slice(1)}-universal.dmg` ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    !/^[A-Za-z0-9+/]{86}==$/.test(sha512)
  )
    throw new Error(`${LATEST} names no Mac build.`);
  return { tag, url, size, sha512 };
}

/**
 * The newest Mac build on dl.ownbase.site now, checked to be there. With
 * `keys` latest.json must carry a signature one of them accepts.
 */
export async function publishedMac(fetcher, keys) {
  const ask = async (url, init) => {
    const response = await fetcher(url, { redirect: "error", ...init });
    if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
    return response;
  };
  const data = Buffer.from(await (await ask(LATEST)).arrayBuffer());
  if (keys.length > 0) {
    const signature = Buffer.from(await (await ask(`${LATEST}.sig`)).text(), "base64");
    if (!keys.some((key) => verify(null, data, key, signature)))
      throw new Error(`${LATEST}.sig does not match ${LATEST}.`);
  }
  const mac = newestMac(JSON.parse(data.toString("utf8")));
  const there = await ask(mac.url, { method: "HEAD" });
  if (Number(there.headers.get("content-length")) !== mac.size)
    throw new Error(`${mac.url} is not ${mac.size} bytes long.`);
  return mac;
}

/**
 * latest.json for the release in <dir>, as an object. `mac` is the newest Mac
 * build, for a release without one of its own, and only for that.
 */
export function feedDocument(dir, tag, mac = null) {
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
      url: `${DOWNLOADS}/${tag}/${encodeURIComponent(key)}`,
      size: statSync(path).size,
      sha512: createHash("sha512").update(readFileSync(path)).digest("base64"),
    };
  }
  const own = Object.keys(files).some((name) => MAC_IMAGE.test(name));
  if (own && mac) throw new Error("the release has a Mac build, though it was said to have none");
  if (!own && !mac) throw new Error("the release has no Mac build, and nothing said it may");
  return mac ? { tag, files, mac } : { tag, files };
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

if (main && command === "newest-mac") {
  // No target: what follows the command is options.
  const named = (name) => process.argv[process.argv.indexOf(`--${name}`) + 1];
  if (!process.argv.includes("--keys") || !process.argv.includes("--out")) {
    console.error("usage: release-feed.mjs newest-mac --keys <updateKey.ts> --out <mac.json>");
    process.exit(2);
  }
  try {
    const keys = shippedKeys(readFileSync(resolve(named("keys")), "utf8"));
    const mac = await publishedMac(fetch, keys);
    writeFileSync(resolve(named("out")), canonicalJson(mac));
    console.log(`The newest Mac build is ${mac.tag}'s.`);
  } catch (error) {
    console.error(
      `::error::No Mac build to point to: ${error instanceof Error ? error.message : error}`,
    );
    process.exit(1);
  }
} else if (main && command === "write") {
  const tag = option("tag");
  if (!target || !tag) {
    console.error("usage: release-feed.mjs write <dir> --tag <tag> [--without-mac <mac.json>]");
    process.exit(2);
  }
  const macPath = option("without-mac");
  const mac = macPath ? JSON.parse(readFileSync(resolve(macPath), "utf8")) : null;
  const out = join(resolve(target), "feed", "latest.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, canonicalJson(feedDocument(resolve(target), tag, mac)));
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
  console.error("usage: release-feed.mjs newest-mac|write|sign …");
  process.exit(2);
}
