import { useCallback, useEffect, useRef, useState } from "react";
import { WORKSPACE_NAME_MAX } from "@ownbase/protocol";
import { type Platform } from "../platform.js";
import { formatDay, formatTime } from "../lib/format.js";
import { inputClass } from "./TextField.js";
import { InlineEditForm } from "./InlineEditForm.js";

export type Hosting = NonNullable<Platform["hosting"]>;

/** What Manage hosting is waiting on, which keeps it from starting anything else. */
export type HostingBusy =
  | "starting"
  | "stopping"
  | "opening"
  | "closing"
  | "policy"
  | "address"
  | "backing-up"
  | "removing"
  | "restoring"
  | "renaming"
  | null;

/** What the last backup, rename or removal did, said in the dialog until another starts. */
export type HostNote = { ok: boolean; text: string };

/**
 * Manage hosting does one thing at a time. `run` starts `work` unless
 * something is under way, and says what is while it runs; it resolves to
 * what `work` gave, or undefined when it did not start. `running` is read
 * where a render's `busy` may be a step behind, as a second press is.
 */
export function useHostingOperation() {
  const pending = useRef(false);
  const [busy, setBusy] = useState<HostingBusy>(null);
  const run = useCallback(
    async <T,>(kind: NonNullable<HostingBusy>, work: () => Promise<T>): Promise<T | undefined> => {
      if (pending.current) return undefined;
      pending.current = true;
      setBusy(kind);
      try {
        return await work();
      } finally {
        pending.current = false;
        setBusy(null);
      }
    },
    [],
  );
  const running = useCallback(() => pending.current, []);
  return { busy, run, running };
}

export type RunOperation = ReturnType<typeof useHostingOperation>["run"];

/**
 * Renames a hosted workspace: resolves to why the name was refused, or null.
 * `onSaved` runs once it is saved, to close the form.
 */
export type SaveName = (
  folder: string,
  previous: string,
  next: string,
  onSaved: () => void,
) => Promise<string | null>;

/**
 * Which listed workspace has a form open in place of its line, by folder.
 * `close` gives focus back to the button that opened it, whose id is
 * `<prefix>-<folder>`; `set` changes it without that.
 */
export function useRowForm(prefix: string) {
  const [folder, set] = useState<string | null>(null);
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (folder !== null || !back.current) return;
    document.getElementById(`${prefix}-${back.current}`)?.focus();
    back.current = null;
  }, [folder, prefix]);
  const close = () => {
    back.current = folder;
    set(null);
  };
  return { folder, set, close };
}

export type RowForm = ReturnType<typeof useRowForm>;

/**
 * What did not happen when OwnBase opened, shown whether or not anything
 * hosts now. A workspace can be live on this network while its public address
 * failed to reopen, and that is exactly the failure a host would otherwise
 * never see. It stays until that part recovers or the host dismisses it.
 */
export function LaunchProblem(props: {
  hosting: Hosting;
  message: string | undefined;
  /** Tries the part that failed again, when this dialog can. */
  onRetry: (() => void) | null;
  disabled: boolean;
  className?: string;
  onError: (text: string | null) => void;
}) {
  const dismiss = props.hosting.dismissLaunchError;
  const [saving, setSaving] = useState(false);
  if (!props.message) return null;
  return (
    <div role="alert" className={`text-sm ${props.className ?? ""}`}>
      <p className="text-alert">{props.message}</p>
      <div className="mt-1 flex flex-wrap gap-3">
        {props.onRetry && (
          <button
            type="button"
            disabled={props.disabled || saving}
            className={linkBtnCls}
            onClick={props.onRetry}
          >
            Try again
          </button>
        )}
        <button
          type="button"
          disabled={props.disabled || saving}
          className={linkBtnCls}
          onClick={() => {
            setSaving(true);
            props.onError(null);
            dismiss().then(
              () => setSaving(false),
              () => {
                setSaving(false);
                props.onError("That message could not be dismissed. Try again.");
              },
            );
          }}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** A small action written as a link, beside what it acts on. */
export const linkBtnCls =
  "whitespace-nowrap text-xs font-medium text-ink underline decoration-ink-faint/60 underline-offset-2 hover:decoration-ink disabled:opacity-40";

/**
 * Renames one hosted workspace where it is shown. Only the name changes: its
 * folder and everything in it stay where they are. Escape calls off the
 * rename rather than closing the dialog. Save always answers: with no name it
 * asks for one, and with the name it has already it just closes the form, as
 * there is nothing to save.
 */
export function RenameForm(props: {
  folder: string;
  name: string;
  /** Something else is under way, so the name cannot be saved yet. */
  blocked: boolean;
  saving: boolean;
  /** Resolves to why the name was refused, or null once it is saved. */
  onSave: (name: string) => Promise<string | null>;
  onCancel: () => void;
}) {
  return (
    <InlineEditForm
      label={`Rename ${props.name}`}
      errorId={`rename-error-${props.folder}`}
      initial={props.name}
      saving={props.saving}
      waiting={props.saving || props.blocked}
      read={(draft) =>
        !draft.trim()
          ? { problem: "Give the workspace a name." }
          : draft.trim() === props.name
            ? null
            : { value: draft }
      }
      onSave={props.onSave}
      onCancel={props.onCancel}
      field={{
        label: `New name for ${props.name}`,
        maxLength: WORKSPACE_NAME_MAX,
        className: inputClass("regular", "min-w-0 flex-1"),
      }}
    />
  );
}

/** "today, 3:04 PM" or "Monday, September 22, 3:04 PM". */
export function backedUpWhen(at: number): string {
  const day = formatDay(at);
  return `${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day}, ${formatTime(at)}`;
}
