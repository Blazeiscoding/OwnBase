import { lazy, Suspense, useState, type RefObject } from "react";
import type { ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { formatReminderTime, reminderPresets } from "../lib/schedule.js";
import { Dialog } from "./Dialog.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { useToast } from "./Toast.js";

const TimePopover = lazy(() =>
  import("./TimePopover.js").then((module) => ({ default: module.TimePopover })),
);

/** Setting and finishing the reminder about one message, and whether its times are open. */
export function useMessageReminder(messageId: ID) {
  const client = useClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);

  function set(at: Date) {
    setOpen(false);
    const when = at.getTime();
    void client.messages.setReminder(messageId, when).then((error) =>
      toast(
        !error
          ? { message: `Reminder set for ${formatReminderTime(when)}.`, kind: "success" }
          : {
              message: failureText("Could not set that reminder.", error),
              action: { label: "Try again", run: () => set(at) },
            },
      ),
    );
  }
  function finish() {
    void client.messages.cancelReminder(messageId).then((error) => {
      if (error)
        toast({
          message: failureText("Could not remove that reminder.", error),
          action: { label: "Try again", run: finish },
        });
    });
  }
  return { open, setOpen, set, finish };
}

/** The times a reminder can come at, over the message it is about. */
export function ReminderTimes({
  anchor,
  onPick,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  onPick: (at: Date) => void;
  onClose: () => void;
}) {
  return (
    <ErrorBoundary
      fallback={
        <Dialog title="Remind me" onClose={onClose}>
          <p role="alert" className="text-sm text-ink-dim">
            Reminders could not load. Reload the app to try again.
          </p>
        </Dialog>
      }
    >
      <Suspense fallback={null}>
        <TimePopover
          label="Remind me"
          presets={reminderPresets()}
          submitLabel={(at) =>
            at ? `Remind me ${formatReminderTime(at.getTime())}` : "Set reminder"
          }
          anchor={anchor}
          onClose={onClose}
          onPick={onPick}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
