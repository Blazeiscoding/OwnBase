import type { ReactNode } from "react";
import { isSnoozed } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { ACCOUNT_MENU, menuItems, useActionContext } from "../lib/actions.js";
import { failureText } from "../lib/failure.js";
import { CLEAR_AFTER, STATUS_PRESETS, statusEnd, statusUntil } from "../lib/status.js";
import { AvatarWithPresence } from "./Avatar.js";
import { Menu, type MenuItem } from "./Menu.js";
import { useToast } from "./Toast.js";

/**
 * You, at the foot of the sidebar: your name and status, and what concerns
 * only you — your profile, your settings, your queued messages, and help.
 * The phone's bottom bar opens the same menu from a button of its own.
 */
export function AccountMenu(props: {
  /** Another button to open it, drawn by its owner; on a phone it opens as a sheet. */
  trigger?: { label: string; className: string; content: ReactNode };
}) {
  const self = useWorkspace((s) => s.self);
  const selfAway = useWorkspace((s) => s.presence[s.self?.id ?? ""] === "away");
  const guest = self?.role === "guest";
  const snoozed = isSnoozed(useWorkspace((s) => s.self?.dndUntil));
  const client = useClient();
  const toast = useToast();
  const actions = useActionContext();
  const items: MenuItem[] = [];
  /** Sets a status straight from the menu: two clicks for the common ones, each ending when it usually does. */
  const setStatus = (statusEmoji: string, statusText: string, statusExpiresAt: number | null) => {
    void client.updateProfile({ statusEmoji, statusText, statusExpiresAt }).then((error) => {
      if (error)
        toast({
          message: failureText("Could not change your status.", error, "Try again."),
          kind: "error",
        });
    });
  };
  if (!guest && self) {
    const ends = self.statusExpiresAt;
    const current =
      `${self.statusEmoji} ${self.statusText}`.trim() + (ends ? ` · ${statusUntil(ends)}` : "");
    if (current)
      items.push({
        id: "clear-status",
        label: "Clear status",
        icon: "close",
        description: current,
        section: "Status",
        ariaLabel: `Clear status, ${current}`,
        onSelect: () => setStatus("", "", null),
      });
    STATUS_PRESETS.slice(0, 3)
      .filter((p) => p.text !== self.statusText)
      .forEach((p, i) => {
        const lasts =
          p.clearAfter === "never"
            ? undefined
            : CLEAR_AFTER.find((c) => c.id === p.clearAfter)!.label;
        items.push({
          id: `status-${p.text}`,
          label: p.text,
          emoji: p.emoji,
          hint: lasts,
          section: !current && i === 0 ? "Set a status" : undefined,
          ariaLabel: `Set status: ${p.text}${lasts ? `, for ${lasts.toLowerCase()}` : ""}`,
          onSelect: () => setStatus(p.emoji, p.text, statusEnd(p.clearAfter)),
        });
      });
  }
  items.push(...menuItems(ACCOUNT_MENU, actions));
  const heading = <AccountHeading guest={guest} snoozed={snoozed} away={selfAway} />;
  if (props.trigger)
    return (
      <Menu
        label="Your account"
        triggerLabel={props.trigger.label}
        items={items}
        heading={heading}
        align="start"
        sheet
        triggerClassName={props.trigger.className}
        triggerContent={props.trigger.content}
      />
    );
  const status = guest
    ? "Guest"
    : self?.statusText || self?.statusEmoji
      ? `${self.statusEmoji} ${self.statusText}`.trim()
      : "Set a status";
  return (
    <div className="min-w-0 flex-1">
      <Menu
        label="Your account"
        triggerLabel={`${self?.displayName ?? "…"}, ${status}, your account`}
        items={items}
        heading={heading}
        width={256}
        align="start"
        triggerClassName="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-ink/[0.05]"
        triggerContent={
          <>
            <AvatarWithPresence
              user={self ?? undefined}
              online={!snoozed && !selfAway}
              away={!snoozed && selfAway}
              size={32}
              ring="var(--color-raised)"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold">
                {self?.displayName ?? "…"}
              </span>
              {/* Between lines a space draws nothing, but keeps the name and the
                  status apart for voice control, which reads the text as written. */}{" "}
              <span className="block truncate text-[12px] text-ink-faint">{status}</span>
            </span>
          </>
        }
      />
    </div>
  );
}

/**
 * Atop the account menu, whose it is: your picture, with whether you are
 * here, your name, and the handle people mention you by.
 */
function AccountHeading(props: { guest: boolean; snoozed: boolean; away: boolean }) {
  const self = useWorkspace((s) => s.self);
  return (
    <div className="flex items-center gap-3">
      <AvatarWithPresence
        user={self ?? undefined}
        online={!props.snoozed && !props.away}
        away={!props.snoozed && props.away}
        size={36}
        ring="var(--color-lifted)"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold text-ink">
          {self?.displayName ?? "…"}
        </div>
        <div className="truncate text-[12px] text-ink-faint">
          {props.guest ? "Guest" : self ? `@${self.handle}` : ""}
        </div>
      </div>
    </div>
  );
}
