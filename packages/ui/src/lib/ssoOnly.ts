import { useEffect, useState } from "react";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";

/**
 * Whether this account signs in by single sign-on alone: the workspace takes
 * passwords from its owner only, and this is not the owner (P9). Its password
 * is an old one the workspace refuses. False until the workspace answers.
 */
export function useSsoOnly(): boolean {
  const client = useClient();
  const owner = useWorkspace((s) => s.self?.role === "owner");
  const [ownerOnly, setOwnerOnly] = useState(false);
  useEffect(() => {
    let alive = true;
    void client.serverInfo().then((info) => {
      if (alive && !(info instanceof ApiError))
        setOwnerOnly(info.signIn?.passwords === "owner_only");
    });
    return () => {
      alive = false;
    };
  }, [client]);
  return ownerOnly && !owner;
}
