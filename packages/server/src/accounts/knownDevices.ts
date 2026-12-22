import type { ID } from "@ownbase/protocol";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Settings } from "../core/settings.js";
import { secretToken } from "../ids.js";

/** An id a device was given for its sign-ins to one account (S3), and the random part limits key on. */
export interface KnownDevice {
  id: string;
  nonce: string;
}

/**
 * The ids devices are given when they sign in (S3), so a later sign-in from
 * the same device spends its own limit rather than the handle's. Nothing is
 * stored: each id carries the workspace's mark for its account.
 */
export function knownDevices(settings: Settings) {
  /** The workspace's mark on `nonce` for the account `userId`. */
  const deviceMark = (nonce: string, userId: ID): Buffer =>
    createHmac("sha256", settings.get("knownDeviceKey"))
      .update(`known-device\n${userId}\n${nonce}`)
      .digest();
  return {
    /**
     * A new id for the device signing in to `userId` now: a random part, and
     * the workspace's mark on it for that account. Its later sign-ins send it
     * back, and only the mark is checked.
     */
    newKnownDevice(userId: ID): KnownDevice {
      const nonce = secretToken();
      return { id: `${nonce}.${deviceMark(nonce, userId).toString("base64url")}`, nonce };
    },
    /** `id` when it is one this workspace gave a device for `userId`, otherwise null. */
    knownDevice(id: string | undefined, userId: ID | undefined): KnownDevice | null {
      if (!id || !userId) return null;
      const [nonce, mark, ...rest] = id.split(".");
      if (!nonce || !mark || rest.length) return null;
      const expected = deviceMark(nonce, userId);
      const given = Buffer.from(mark, "base64url");
      return given.length === expected.length && timingSafeEqual(given, expected)
        ? { id, nonce }
        : null;
    },
  };
}
