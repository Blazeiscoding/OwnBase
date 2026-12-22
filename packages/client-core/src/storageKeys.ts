// The names and the order of what this device keeps, which both deviceStorage.ts
// and addressTrust.ts need.
import type { StorageHost } from "./deviceStorage.js";

/** Where one account keeps one kind of thing for one workspace on this device. */
export function workspaceKey(
  workspaceId: string,
  selfId: string,
  kind: string,
  suffix?: string,
): string {
  const parts = [workspaceId, selfId, kind, ...(suffix === undefined ? [] : [suffix])];
  return `local:v1:${parts.map(encodeURIComponent).join(":")}`;
}

const queues = new WeakMap<StorageHost, Map<string, Promise<void>>>();

/** Runs `operation` once every earlier one on the same key has settled. */
export function serialized<T>(
  platform: StorageHost,
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const queue = queues.get(platform) ?? new Map<string, Promise<void>>();
  queues.set(platform, queue);
  const previous = queue.get(key);
  let result: Promise<T>;
  try {
    // An uncontended write is still asked for immediately: pagehide cannot
    // rely on another turn to save the final keystroke.
    result = previous ? previous.then(operation) : operation();
  } catch (error) {
    result = Promise.reject(error);
  }
  // A rejected operation reaches its caller without blocking later retries.
  const settled = result.then(
    () => {},
    () => {},
  );
  queue.set(key, settled);
  void settled.then(() => {
    if (queue.get(key) === settled) queue.delete(key);
  });
  return result;
}
