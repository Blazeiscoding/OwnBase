import { lazy, Suspense, type Ref, type RefObject } from "react";
import type { RepeatRule } from "@ownbase/protocol";
import { formatScheduleShort, schedulePresets } from "../lib/schedule.js";
import type { ScheduledSend } from "../lib/useScheduledSend.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";

// Choosing a time to send is now and then, so its picker loads on first use.
const TimePopover = lazy(() =>
  import("./TimePopover.js").then((module) => ({ default: module.TimePopover })),
);
// A scheduled send whose answer was lost, rare enough to load only then.
const UnsureScheduled = lazy(() =>
  import("./ScheduleRecovery.js").then((module) => ({ default: module.UnsureScheduled })),
);
const ScheduleReadFailed = lazy(() =>
  import("./ScheduleRecovery.js").then((module) => ({ default: module.ScheduleReadFailed })),
);

/** What became of a scheduled send, or of one from before whose answer was lost. */
export function SendLaterNotices({ later }: { later: ScheduledSend }) {
  return (
    <>
      {later.pending && (
        <Suspense fallback={null}>
          <UnsureScheduled
            files={later.pending.fileIds?.length ?? 0}
            busy={later.busy}
            onCheck={() => void later.recover()}
            onKeep={() => void later.recover(true)}
          />
        </Suspense>
      )}
      {!later.ready && later.error && (
        <Suspense fallback={null}>
          <ScheduleReadFailed
            busy={later.busy}
            onRetry={later.retry}
            onKeep={() => void later.recover(true)}
          />
        </Suspense>
      )}
      {later.busy && (
        <p role="status" className="mb-2 text-sm text-ink-faint">
          Scheduling your message…
        </p>
      )}
      {later.note && (
        <p role="status" className="mb-2 text-sm text-ink-dim">
          {later.note}
        </p>
      )}
    </>
  );
}

/** The clock beside Send, which opens the choice of times. */
export function SendLaterButton({
  later,
  ref,
}: {
  later: ScheduledSend;
  ref: Ref<HTMLButtonElement>;
}) {
  return (
    <Tooltip label="Send later">
      <button
        ref={ref}
        onClick={later.toggle}
        aria-label="Send later"
        aria-haspopup="dialog"
        aria-expanded={later.open}
        className={`touch-target flex size-8 items-center justify-center rounded-lg transition-colors hover:bg-ink/[0.07] hover:text-ink ${
          later.open ? "bg-ink/[0.08] text-ink" : "text-ink-faint"
        }`}
      >
        <Icon name="clock" size={17} />
      </button>
    </Tooltip>
  );
}

/** The choice of times, open from the clock. */
export function SendLaterPicker({
  anchor,
  withFiles,
  onPick,
  onClose,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  /** The message has files, so it cannot repeat. */
  withFiles: boolean;
  onPick: (at: Date, repeat?: RepeatRule) => void;
  onClose: () => void;
}) {
  return (
    <ErrorBoundary
      fallback={
        <p role="alert" className="px-2 pt-1 text-xs text-ink-dim">
          Send later could not load. Reload the app to try again.
        </p>
      }
    >
      <Suspense fallback={null}>
        <TimePopover
          label="Send later"
          presets={schedulePresets()}
          submitLabel={(at) =>
            at ? `Schedule for ${formatScheduleShort(at.getTime())}` : "Schedule message"
          }
          anchor={anchor}
          onClose={onClose}
          onPick={onPick}
          repeatable={withFiles ? "A message with files cannot repeat." : true}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
