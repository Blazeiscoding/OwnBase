import { useId } from "react";
import type { ConfirmRequest } from "./Confirm.js";
import { Dialog } from "./Dialog.js";
import { buttonClass } from "./Button.js";

/** The question `useConfirm` asks, drawn only once something asks it. */
export function ConfirmDialog({
  request,
  settle,
}: {
  request: ConfirmRequest;
  settle: (confirmed: boolean) => void;
}) {
  const { title, body, confirmLabel, cancelLabel = "Cancel", destructive } = request;
  const bodyId = useId();
  const describedBy = body ? bodyId : undefined;
  return (
    <Dialog title={title} onClose={() => settle(false)} width={400} describedBy={describedBy}>
      {body && (
        <div id={describedBy} className="mb-4 text-sm text-ink-dim">
          {body}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          // First in the DOM so a destructive action is not what focus lands
          // on, and so Tab reaches it before the button that cannot be undone.
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus moves into the question as it opens, onto the choice that undoes nothing
          autoFocus={destructive}
          onClick={() => settle(false)}
          className={buttonClass("quiet")}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus moves into the question as it opens, onto its action when that is safe
          autoFocus={!destructive}
          onClick={() => settle(true)}
          className={destructive ? buttonClass("danger") : buttonClass("primary")}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
