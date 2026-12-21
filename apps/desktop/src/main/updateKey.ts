import { createPublicKey, type KeyObject } from "node:crypto";

/**
 * The public halves of the Ed25519 keys that sign the update feed: the
 * Release workflow's `feed` job signs dl.ownbase.site/latest.json into
 * latest.json.sig, and updateFeed.ts refuses an update whose signature no key
 * here accepts. Each is the key's SPKI DER in base64, one line, as
 * `node scripts/make-update-key.mjs <path outside the repository>` prints it.
 *
 * MAIN signs every release. Its private half is the secret UPDATE_SIGNING_KEY
 * of the repository's `release` environment. BACKUP is kept offline and signs
 * nothing until MAIN is lost or leaks: then it becomes the secret, a release
 * signed with it ships a new BACKUP here, and installs that trusted the old
 * pair still update, since they hold BACKUP too.
 *
 * NO_KEY_YET is the stand-in until the owner makes the keys. While both are
 * NO_KEY_YET nothing is checked, exactly as before signing existed, so this
 * file can ship before the keys do.
 */
export const NO_KEY_YET = "NO-KEY-YET: run scripts/make-update-key.mjs";

// ↓ Paste what scripts/make-update-key.mjs prints over each of these. ↓
export const UPDATE_KEY_MAIN: string = NO_KEY_YET;
export const UPDATE_KEY_BACKUP: string = NO_KEY_YET;

/**
 * The keys among `values`. NO_KEY_YET is no key; anything else must be an
 * Ed25519 public key, or this throws, so a half-pasted key fails the tests
 * and the build rather than quietly turning the check off.
 */
export function updateKeys(values: readonly string[]): KeyObject[] {
  return values
    .filter((value) => value !== NO_KEY_YET)
    .map((value) => {
      let key: KeyObject | null = null;
      try {
        key = createPublicKey({ key: Buffer.from(value, "base64"), format: "der", type: "spki" });
      } catch {}
      if (key?.asymmetricKeyType !== "ed25519")
        throw new Error(`updateKey.ts: ${value.slice(0, 24)}… is not an Ed25519 public key.`);
      return key;
    });
}

/** The keys this build trusts; empty while updateKey.ts holds NO_KEY_YET. */
export const UPDATE_KEYS: readonly KeyObject[] = updateKeys([UPDATE_KEY_MAIN, UPDATE_KEY_BACKUP]);
