import { useClient, useWorkspace } from "../context.js";
import { useLoad } from "./useLoad.js";

/**
 * Whether this account signs in by single sign-on alone: the workspace takes
 * passwords from its owner only, and this is not the owner (P9). Its password
 * is an old one the workspace refuses. False until the workspace answers.
 */
export function useSsoOnly(): boolean {
  const client = useClient();
  const owner = useWorkspace((s) => s.self?.role === "owner");
  const { value: info } = useLoad(() => client.serverInfo(), [client]);
  return info?.signIn?.passwords === "owner_only" && !owner;
}
