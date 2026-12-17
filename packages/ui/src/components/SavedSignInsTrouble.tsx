import { buttonClass } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { Icon } from "./Icon.js";

/**
 * The saved sign-ins could not be read, so nothing opens. Shown only then, so
 * it stays out of the first download.
 */
export function RestoreFailed(props: {
  desktop: boolean;
  onRetry: () => void;
  onForget: () => void;
}) {
  return (
    <div className="flex h-full items-center justify-center bg-ground p-6">
      <div className="w-full max-w-md rounded-3xl border border-edge bg-raised p-8 text-center text-ink shadow-sm">
        <span
          className="mx-auto mb-5 flex size-12 items-center justify-center rounded-2xl bg-alert/10 text-alert"
          aria-hidden="true"
        >
          <Icon name="alert" size={22} />
        </span>
        <h1 className="text-xl font-semibold tracking-tight">
          OwnBase could not open your saved sign-ins
        </h1>
        <p role="alert" className="mt-3 text-sm leading-relaxed text-ink-dim">
          {props.desktop
            ? "Unlock your computer's password store, or sign in to the computer account that saved them. Then press Try again. If that does not help, restart OwnBase. Your sign-ins are still on this device."
            : "Your browser would not let OwnBase read what it saved. Nothing was deleted. Check that your browser lets this site store data, then press Try again."}
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-2">
          <button type="button" className={buttonClass("primary")} onClick={props.onRetry}>
            Try again
          </button>
          <button type="button" className={buttonClass("secondary")} onClick={props.onForget}>
            Forget saved sign-ins
          </button>
        </div>
      </div>
    </div>
  );
}

/** Asks before the saved sign-ins are removed from this device. */
export function ForgetSignInsDialog(props: {
  busy: boolean;
  failed: boolean;
  onClose: () => void;
  onForget: () => void;
}) {
  return (
    <Dialog
      title="Forget saved sign-ins?"
      onClose={() => {
        if (!props.busy) props.onClose();
      }}
      dismissible={!props.busy}
    >
      <p className="text-sm text-ink-dim">
        This removes the sign-ins saved on this device. Then you sign in again. Drafts, messages
        waiting to send and workspaces you host stay on this device.
      </p>
      {props.failed && (
        <p role="alert" className="mt-3 text-sm text-alert">
          Could not remove the saved sign-ins. Check that OwnBase can save to this device, then try
          again.
        </p>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          className={buttonClass("quiet")}
          disabled={props.busy}
          onClick={props.onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className={buttonClass("primary")}
          disabled={props.busy}
          onClick={props.onForget}
        >
          {props.busy ? "Forgetting…" : "Forget and sign in again"}
        </button>
      </div>
    </Dialog>
  );
}
