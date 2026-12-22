import { useRef, useState } from "react";
import { isImeKey } from "../lib/textInput.js";
import { buttonClass } from "./Button.js";

/**
 * One field that takes the place of a line to change one thing on it, such
 * as a hosted workspace's name or port, with Save and Cancel beside it.
 * Escape calls it off rather than closing the dialog. Save always answers:
 * what cannot be saved is said under the field, and what is already so just
 * closes the form, as there is nothing to save.
 */
export function InlineEditForm<T>(props: {
  /** The form's name, such as "Rename Team". */
  label: string;
  errorId: string;
  initial: string;
  saving: boolean;
  /** Save cannot be sent yet: saving, or something else under way. */
  waiting: boolean;
  /** What the draft asks for: a value to save, null when that is already so, or why it cannot be saved. */
  read: (draft: string) => { value: T } | { problem: string } | null;
  /** Resolves to why the value was refused, or null once it is saved. */
  onSave: (value: T) => Promise<string | null>;
  onCancel: () => void;
  field: {
    label: string;
    maxLength: number;
    inputMode?: "numeric";
    className: string;
    /** The field in a box this wide, rather than filling the line. */
    box?: string;
  };
}) {
  const [draft, setDraft] = useState(props.initial);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const { errorId } = props;
  const input = (
    <input
      ref={field}
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the field takes the place of the line it changes, so it takes focus in its place
      autoFocus
      inputMode={props.field.inputMode}
      aria-label={props.field.label}
      maxLength={props.field.maxLength}
      value={draft}
      // Read-only rather than disabled while saving, so focus stays here.
      readOnly={props.saving}
      aria-invalid={!!error}
      aria-errormessage={error ? errorId : undefined}
      aria-describedby={error ? errorId : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        setError(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isImeKey(event.nativeEvent)) return;
        event.preventDefault();
        props.onCancel();
      }}
      className={props.field.className}
    />
  );
  return (
    <form
      aria-label={props.label}
      noValidate
      className="min-w-0 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (props.waiting) return;
        const asked = props.read(draft);
        if (asked === null) props.onCancel();
        else if ("problem" in asked) {
          setError(asked.problem);
          field.current?.focus();
        } else
          void props.onSave(asked.value).then((refusal) => {
            setError(refusal);
            if (refusal) field.current?.focus();
          });
      }}
    >
      <div className="flex gap-2">
        {props.field.box ? <div className={props.field.box}>{input}</div> : input}
        <button
          type="submit"
          aria-disabled={props.waiting || undefined}
          className={buttonClass("secondary", "shrink-0")}
        >
          {props.saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          disabled={props.saving}
          onClick={props.onCancel}
          className={buttonClass("quiet", "shrink-0")}
        >
          Cancel
        </button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-alert">
          {error}
        </p>
      )}
    </form>
  );
}
