import type { ID } from "@ownbase/protocol";
import type { PendingMessage } from "@ownbase/client-core";
import { useWorkspace } from "../context.js";

/**
 * The sends waiting in one conversation (a thread when `threadRootId` is
 * given), by nonce. A list holds them as a string, which stays equal while
 * only an upload's progress moves: the list then keeps still, and each row,
 * reading its own send with `usePendingSend`, redraws on its own (O20).
 */
export function usePendingNonces(channelId: ID, threadRootId: ID | null): string[] {
  const joined = useWorkspace((s) => {
    let nonces = "";
    for (const p of s.pending) {
      const here = threadRootId
        ? p.threadRootId === threadRootId
        : p.channelId === channelId && !p.threadRootId;
      // Nonces are hex, so a space cannot be part of one.
      if (here) nonces = nonces ? `${nonces} ${p.nonce}` : p.nonce;
    }
    return nonces;
  });
  return joined ? joined.split(" ") : [];
}

/** One waiting send, or undefined once it has gone. */
export function usePendingSend(nonce: string): PendingMessage | undefined {
  return useWorkspace((s) => s.pending.find((p) => p.nonce === nonce));
}
