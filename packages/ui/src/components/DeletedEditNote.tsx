import type { ID } from "@ownbase/protocol";
import { editDraftKey, readableText } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { readEditDraft } from "../lib/drafts.js";
import { writeClipboard } from "../lib/useCopy.js";
import { useToast } from "./Toast.js";

/** Where a message being edited here was, once someone else deleted it. */
export function DeletedEditNote({ channelId, messageId }: { channelId: ID; messageId: ID }) {
  const client = useClient();
  const toast = useToast();
  const key = editDraftKey(channelId, messageId);
  const edit = readEditDraft(useWorkspace((s) => s.drafts[key]));
  if (!edit?.text.trim()) return null;
  const text = readableText(client.state, edit.text);
  return (
    <div
      role="group"
      aria-label="Your unsaved edit"
      className="mx-4 my-1 rounded-lg border border-edge px-4 py-2"
    >
      <p className="text-[13px] text-ink-faint">
        This message was deleted. Your edit was not saved.
      </p>
      <p className="bidi-text mt-1 max-h-40 overflow-y-auto whitespace-pre-line break-words text-[15px] text-ink-dim">
        {text}
      </p>
      <div className="mt-2 flex gap-1">
        <button
          type="button"
          onClick={() =>
            void writeClipboard(text).then((ok) =>
              toast(
                ok
                  ? { message: "Edit copied.", kind: "success" }
                  : { message: "Could not copy the edit.", kind: "error" },
              ),
            )
          }
          className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink"
        >
          Copy text
        </button>
        <button
          type="button"
          onClick={() => client.setDraft(key, "")}
          className="rounded-md px-2 py-1 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-alert"
        >
          Discard
        </button>
      </div>
    </div>
  );
}
