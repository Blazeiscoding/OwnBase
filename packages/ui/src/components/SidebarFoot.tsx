import { lazy, Suspense } from "react";
import { isSnoozed } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { offered, runAction, type ActionContext } from "../lib/actions.js";
import { failureText } from "../lib/failure.js";
import { useMinute } from "../lib/localTime.js";
import { resumeTime, snoozeOptions } from "../lib/snooze.js";
import { AccountMenu } from "./AccountMenu.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import { useToast } from "./Toast.js";
import { Tooltip } from "./Tooltip.js";

// Only an account with a notification schedule (K12) needs its line.
const ScheduleNotice = lazy(() =>
  import("./ScheduleNotice.js").then((module) => ({ default: module.ScheduleNotice })),
);

/** Discord's floating panel: you, across the foot of the rail and the list. */
export function SidebarFoot({ actions }: { actions: ActionContext }) {
  const dndUntil = useWorkspace((s) => s.self?.dndUntil ?? null);
  // A pause ends by the clock alone, with nothing else to draw this again.
  const snoozed = isSnoozed(dndUntil, useMinute());
  const schedule = useWorkspace((s) => s.notifySchedule);
  return (
    <footer className="user-panel m-2 mt-0 shrink-0 rounded-xl border border-edge bg-raised p-1.5 shadow-[0_8px_24px_-12px_rgb(0_0_0/0.5)]">
      {snoozed ? (
        <SnoozedNotice until={dndUntil!} />
      ) : (
        schedule && (
          <Suspense fallback={null}>
            <ScheduleNotice schedule={schedule} />
          </Suspense>
        )
      )}
      <div className="flex items-center gap-0.5">
        <AccountMenu />
        {!snoozed && <SnoozeControl />}
        {offered(actions, "account-settings") && (
          <Tooltip label="Settings">
            <button
              onClick={() => runAction(actions, "account-settings")}
              aria-label="Settings"
              className="group/gear flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
            >
              <Icon
                name="settings"
                size={17}
                className="transition-transform duration-300 group-hover/gear:rotate-45"
              />
            </button>
          </Tooltip>
        )}
      </div>
    </footer>
  );
}

/** While notifications are paused: until when, and a way to resume now. */
function SnoozedNotice({ until }: { until: number }) {
  const toast = useToast();
  const client = useClient();
  const resumesAt = resumeTime(until, new Date());
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg bg-ink/[0.05] px-2.5 py-1.5">
      <span className="text-ink-dim">
        <Icon name="bellOff" size={14} />
      </span>
      <span className="min-w-0 flex-1 text-[12px] text-ink-dim">Paused until {resumesAt}</span>
      <button
        onClick={() =>
          void client.preferences.snoozeNotifications(null).then((error) => {
            if (error) toast({ message: failureText("Could not resume notifications.", error) });
          })
        }
        className="rounded px-1 text-[12px] font-medium text-ink hover:underline"
      >
        Resume
      </button>
    </div>
  );
}

/** Do Not Disturb: pause notifications for a while. */
function SnoozeControl() {
  const client = useClient();
  const toast = useToast();
  return (
    <Menu
      label="Pause notifications"
      tooltip="Pause notifications"
      // Headed, so "30 minutes" reads as how long to pause, not a reminder.
      items={snoozeOptions(new Date()).map((o, index) => ({
        id: o.label,
        label: o.label,
        section: index === 0 ? "Pause notifications" : undefined,
        onSelect: () =>
          void client.preferences.snoozeNotificationsUntil(o.until()).then((error) => {
            if (error) toast({ message: failureText("Could not pause notifications.", error) });
          }),
      }))}
      triggerClassName="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink"
      triggerContent={
        <>
          <Icon name="bell" size={17} />
          <span className="sr-only">Pause notifications</span>
        </>
      }
    />
  );
}
