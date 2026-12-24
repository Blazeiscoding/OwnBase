import type { ReactNode } from "react";
import type { ScheduledSend } from "../lib/useScheduledSend.js";
import { Icon } from "./Icon.js";

/** What to do about a request from before: one that is unsure, or one that could not be read. */
export function ScheduleRecovery({ later }: { later: ScheduledSend }) {
  return (
    <>
      {later.pending && (
        <UnsureScheduled
          files={later.pending.fileIds?.length ?? 0}
          busy={later.busy}
          onCheck={() => void later.recover()}
          onKeep={() => void later.recover(true)}
        />
      )}
      {!later.ready && later.error && (
        <ScheduleReadFailed
          busy={later.busy}
          onRetry={later.retry}
          onKeep={() => void later.recover(true)}
        />
      )}
    </>
  );
}

/** Keeping the draft rather than checking again, folded away below the way to check. */
function KeepDraft(props: { busy: boolean; onKeep: () => void; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 hover:text-ink">
        <Icon
          name="chevronDown"
          size={14}
          className="-rotate-90 transition-transform group-open:rotate-0"
        />
        Keep this draft instead
      </summary>
      {props.children}
      <button
        disabled={props.busy}
        className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
        onClick={props.onKeep}
      >
        Keep the draft and stop checking
      </button>
    </details>
  );
}

/**
 * A scheduled send whose answer was lost (E3): checking again cannot schedule
 * it twice. Shown only then, so it loads only then.
 */
function UnsureScheduled(props: {
  files: number;
  busy: boolean;
  onCheck: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="mb-2 space-y-2 rounded-lg border border-edge p-3 text-sm text-ink-dim">
      <p>
        OwnBase could not tell if this message was scheduled. Check again uses the same{" "}
        {!props.files
          ? "text and time"
          : props.files === 1
            ? "text, time and file"
            : `text, time and ${props.files} files`}
        . It cannot schedule the message twice.
      </p>
      <button
        disabled={props.busy}
        className="mr-3 font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
        onClick={props.onCheck}
      >
        Check again
      </button>
      <KeepDraft busy={props.busy} onKeep={props.onKeep}>
        <p className="my-2">
          Look in Scheduled first. Keeping the draft does not cancel a message that is already
          scheduled. If you send it again, it could go out twice.
        </p>
      </KeepDraft>
    </div>
  );
}

/** The request kept on this device from an earlier try could not be read. */
function ScheduleReadFailed(props: { busy: boolean; onRetry: () => void; onKeep: () => void }) {
  return (
    <div className="mb-2 text-sm">
      <button
        className="mr-3 font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
        onClick={props.onRetry}
      >
        Try again
      </button>
      <KeepDraft busy={props.busy} onKeep={props.onKeep}>
        <p>
          Look in Scheduled before you send this draft again. Keeping it does not cancel a message
          that is already scheduled.
        </p>
      </KeepDraft>
    </div>
  );
}
