import { useId, useState, type SubmitEvent } from "react";
import { describedPicture, descriptionOf } from "@ownbase/client-core";
import { PICTURE_DESCRIPTION_MAX } from "@ownbase/protocol";
import { buttonClass } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { Icon } from "./Icon.js";
import { inputCls } from "./TextField.js";

/**
 * A staged picture's Describe button, and the window it opens. Saved words
 * come back as the same picture carrying them, for the composer to swap in.
 */
export function DescribePicture({
  file,
  onReplace,
}: {
  file: File;
  onReplace: (described: File) => void;
}) {
  const [open, setOpen] = useState(false);
  const description = descriptionOf(file);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${description ? "Change the description of" : "Describe"} ${file.name}`}
        className={`touch-target flex h-6 shrink-0 items-center gap-1 self-start rounded px-1 text-[11px] font-medium transition-colors hover:text-ink ${description ? "text-copper" : "text-ink-faint"}`}
      >
        <Icon name="edit" size={12} />
        {description ? "Described" : "Describe"}
      </button>
      {open && (
        <PictureDescriptionDialog
          name={file.name}
          initial={description ?? ""}
          onSave={(words) => onReplace(describedPicture(file, words))}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * Describes a picture waiting to be sent, for anyone who cannot see it: a
 * screen reader reads the words in place of the file's name. Saving empty
 * words takes a description away.
 */
export function PictureDescriptionDialog({
  name,
  initial,
  onSave,
  onClose,
}: {
  /** The picture's file name, to say which picture this is. */
  name: string;
  initial: string;
  onSave: (description: string) => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState(initial);
  const fieldId = useId();
  const hintId = useId();

  function submit(event: SubmitEvent) {
    event.preventDefault();
    onSave(words.trim());
    onClose();
  }

  return (
    <Dialog startsInField title="Describe this picture" onClose={onClose} width={440}>
      <form noValidate onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor={fieldId} className="mb-1.5 block text-[13px] font-medium text-ink-dim">
            What {name} shows
          </label>
          <textarea
            id={fieldId}
            value={words}
            rows={3}
            maxLength={PICTURE_DESCRIPTION_MAX}
            placeholder="A whiteboard with the launch plan, three columns of sticky notes"
            onChange={(event) => setWords(event.target.value)}
            aria-describedby={hintId}
            className={`${inputCls} resize-y`}
          />
          <p id={hintId} className="mt-1.5 text-xs text-ink-faint">
            Screen readers read this in place of the file name. Leave it empty for no description.
          </p>
        </div>
        <div className="dialog-foot flex justify-end gap-2">
          <button type="button" onClick={onClose} className={buttonClass("secondary")}>
            Cancel
          </button>
          <button type="submit" className={buttonClass("primary")}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
