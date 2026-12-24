import type { WorkspaceClient } from "@ownbase/client-core";
import { useLoad } from "./useLoad.js";

/**
 * The largest file this workspace takes, so one over it is turned away as it
 * is attached rather than after it has uploaded. Null until known, or when it
 * could not be read.
 */
export function useMaxFileBytes(client: WorkspaceClient, enabled = true): number | null {
  // A guest attaches nothing, and the server keeps its storage from guests.
  const { value } = useLoad(() => (enabled ? client.maxFileBytes() : null), [client, enabled]);
  return value ?? null;
}

/** Splits files into those within `max` and those over it. */
export function withinLimit(files: File[], max: number | null): { ok: File[]; over: File[] } {
  if (max === null) return { ok: files, over: [] };
  const ok: File[] = [];
  const over: File[] = [];
  for (const file of files) (file.size > max ? over : ok).push(file);
  return { ok, over };
}
