import { useEffect, useRef, useState, type RefObject } from "react";
import type { ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { nearestComposer, refocusComposer } from "../lib/editRequest.js";
import { failureText } from "../lib/failure.js";
import { useConfirm } from "./Confirm.js";

/** Deletes the message `row` shows, once confirmed, and says why if it was not. */
export function useMessageDeletion(messageId: ID, row: RefObject<HTMLElement | null>) {
  const client = useClient();
  const confirm = useConfirm();
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The message box to type in once this row has gone after a deletion asked
   * from it: the row, and the menu button focus went back to, go only when the
   * deletion comes back from the server.
   */
  const afterDeletion = useRef<HTMLTextAreaElement | null | undefined>(undefined);
  useEffect(
    () => () => {
      if (afterDeletion.current !== undefined) refocusComposer(afterDeletion.current);
    },
    [],
  );

  async function ask() {
    if (deleting) return;
    const box = nearestComposer(row.current);
    const go = await confirm({
      title: "Delete this message?",
      body: "Everyone in the conversation stops seeing it.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!go) return;
    setDeleting(true);
    setError(null);
    const refused = await client.deleteMessage(messageId);
    setDeleting(false);
    // A refusal is an answer, such as a message kept for the workspace's
    // records (P12); anything else may have gone through.
    if (refused)
      setError(
        refused.status >= 400 && refused.status < 500
          ? failureText("The message was not deleted.", refused, "Try again.")
          : "Could not tell if the message was deleted. Check your connection, then try again.",
      );
    else afterDeletion.current = box;
  }
  return { deleting, error, ask };
}
