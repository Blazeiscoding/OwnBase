import { KNOWN_DEVICE_MAX } from "@ownbase/protocol";
import type { DeviceStorage } from "@ownbase/client-core";

/**
 * Where this device keeps the ids workspaces gave it at sign-in (S3), by
 * workspace address and handle. A sign-in that sends its id back spends a
 * budget of its own, so strangers guessing at the handle from many networks
 * do not keep its owner out here. Kept apart from the saved sign-ins, which
 * signing out removes: signing in again is when the id is needed.
 */
export const KNOWN_DEVICES_KEY = "ownbase-known-devices";

const entry = (url: string, handle: string) => `${url} ${handle.toLowerCase()}`;

async function stored(storage: DeviceStorage): Promise<Record<string, unknown>> {
  try {
    const value = await storage.get<unknown>(KNOWN_DEVICES_KEY);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    // Unreadable: sign in as a stranger would, which still works.
    return {};
  }
}

/** The id this device was given for `handle` at `url`, if it has one. */
export async function knownDeviceFor(
  storage: DeviceStorage,
  url: string,
  handle: string,
): Promise<string | undefined> {
  const id = (await stored(storage))[entry(url, handle)];
  return typeof id === "string" && id && id.length <= KNOWN_DEVICE_MAX ? id : undefined;
}

/** Keeps the id a sign-in to `handle` at `url` gave this device. */
export async function rememberKnownDevice(
  storage: DeviceStorage,
  url: string,
  handle: string,
  id: string | undefined,
): Promise<void> {
  if (!id) return;
  const all = await stored(storage);
  if (all[entry(url, handle)] === id) return;
  try {
    await storage.set(KNOWN_DEVICES_KEY, { ...all, [entry(url, handle)]: id });
  } catch {
    // Not kept: the next sign-in here is a stranger's, and gets a new one.
  }
}
