import { useEffect, useState } from "react";
import { slowmodeEvery, slowmodeLeft, type ID } from "@ownbase/protocol";
import { selfIsAdministrator } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { settingMark } from "../lib/accountSections.js";
import { Avatar } from "./Avatar.js";
import { Icon } from "./Icon.js";
import { buttonClass } from "./Button.js";
import { formatTime, sameDay } from "../lib/format.js";
import { formatReminderTime } from "../lib/schedule.js";

function useUnblock(userId: ID) {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function unblock() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const error = await client.setBlocked(userId, false);
    setBusy(false);
    setFailed(error !== null);
  }
  return { busy, failed, unblock };
}

/**
 * In place of the composer, in a direct message with someone this account
 * blocked (E12): nothing goes to them until they are unblocked.
 */
export function BlockedComposer({ userId }: { userId: ID }) {
  const name = useWorkspace((s) => s.users[userId]?.displayName ?? "this person");
  const { busy, failed, unblock } = useUnblock(userId);
  return (
    <div className="shrink-0 px-4 pb-5">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-edge bg-ink/[0.03] px-4 py-3">
        <Icon name="ban" size={16} className="shrink-0 text-ink-faint" />
        <p className="min-w-0 flex-1 text-sm text-ink-dim">
          You blocked {name}. OwnBase hides their messages, and you cannot write to them here until
          you unblock them.
        </p>
        <button
          type="button"
          className={buttonClass("secondary")}
          aria-disabled={busy || undefined}
          onClick={() => void unblock()}
        >
          {busy ? "Unblocking…" : "Unblock"}
        </button>
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-sm text-alert">
          Could not unblock {name}. Check your connection and try again.
        </p>
      )}
    </div>
  );
}

/**
 * In place of the composer, in a direct message with someone whose account is
 * deactivated: they read nothing new until an admin reactivates them.
 */
export function DeactivatedComposer({ userId }: { userId: ID }) {
  const name = useWorkspace((s) => s.users[userId]?.displayName ?? "This person");
  const admin = useWorkspace(selfIsAdministrator);
  return (
    <div className="shrink-0 px-4 pb-5">
      <div className="flex items-center gap-3 rounded-xl border border-edge bg-ink/[0.03] px-4 py-3">
        <Icon name="info" size={16} className="shrink-0 text-ink-faint" />
        <p className="min-w-0 flex-1 text-sm text-ink-dim">
          {name}'s account is deactivated, so they cannot read new messages here.{" "}
          {admin ? "You can reactivate it in People." : "An admin can reactivate it."}
        </p>
      </div>
    </div>
  );
}

/** In place of the composer in an announcement channel this account does not manage (K23). */
export function OnlyReplies() {
  return (
    <div className="shrink-0 px-4 pb-5">
      <p className="flex items-center gap-3 rounded-xl border border-edge bg-ink/[0.03] px-4 py-3 text-sm text-ink-dim">
        <Icon name="megaphone" size={16} className="shrink-0 text-ink-faint" />
        Only channel managers and admins post here. You can reply in threads.
      </p>
    </div>
  );
}

/**
 * Near the composer in a slowed channel (K24): how often each person may
 * send, and, while this account waits, how long is left. Send pressed
 * meanwhile is said once to a screen reader, not every second.
 */
export function SlowmodeLine(props: { seconds: number; until: number; asked: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (props.until <= Date.now()) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= props.until) clearInterval(timer);
    }, 250);
    return () => clearInterval(timer);
  }, [props.until]);
  const left = Math.ceil((props.until - now) / 1000);
  const waiting = left > 0 ? `You can send again in ${slowmodeLeft(left)}.` : null;
  const [said, setSaid] = useState<{ asked: number; words: string } | null>(null);
  if (props.asked > 0 && said?.asked !== props.asked && waiting)
    setSaid({ asked: props.asked, words: waiting });
  return (
    <p
      className={`mb-2 flex items-center gap-1.5 text-xs ${
        waiting && said?.asked === props.asked ? "text-ink" : "text-ink-faint"
      }`}
    >
      <Icon name="clock" size={13} className="shrink-0" />
      {waiting ?? `Slowmode is on: one message every ${slowmodeEvery(props.seconds)}.`}
      {said && (
        <span key={said.asked} role="alert" className="sr-only">
          {said.words}
        </span>
      )}
    </p>
  );
}

/**
 * In place of the composer while an admin has this account timed out (K24):
 * until when, and why, when they said.
 */
export function TimedOut() {
  const timeout = useWorkspace((s) => s.timeout);
  const skew = useWorkspace((s) => s.clockSkewMs ?? 0);
  if (!timeout) return null;
  const end = timeout.until - skew;
  const when = sameDay(end, Date.now()) ? formatTime(end) : formatReminderTime(end);
  return (
    <div className="shrink-0 px-4 pb-5">
      <div className="flex items-start gap-3 rounded-xl border border-edge bg-ink/[0.03] px-4 py-3 text-sm text-ink-dim">
        <Icon name="clock" size={16} className="mt-0.5 shrink-0 text-ink-faint" />
        <div className="min-w-0">
          <p>You're timed out until {when}. You can still read.</p>
          {timeout.reason && (
            <p dir="auto" className="mt-1 break-words text-ink-faint">
              Reason: {timeout.reason}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function BlockedRow({ userId }: { userId: ID }) {
  const user = useWorkspace((s) => s.users[userId]);
  const { busy, failed, unblock } = useUnblock(userId);
  const name = user?.displayName ?? "Someone who left";
  return (
    <li className="flex flex-wrap items-center gap-3 py-2.5">
      <Avatar user={user} size={28} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{name}</p>
        {user && <p className="truncate font-mono text-[11px] text-ink-faint">@{user.handle}</p>}
        {failed && (
          <p role="alert" className="text-xs text-alert">
            Could not unblock. Try again.
          </p>
        )}
      </div>
      <button
        type="button"
        className={buttonClass("secondary")}
        aria-label={`Unblock ${name}`}
        aria-disabled={busy || undefined}
        onClick={() => void unblock()}
      >
        {busy ? "Unblocking…" : "Unblock"}
      </button>
    </li>
  );
}

/**
 * Account settings > Security's list of the people this account blocked
 * (E12).
 */
export function BlockedPeople() {
  const blocked = useWorkspace((s) => s.blocked);
  return (
    <section
      {...settingMark("blocked-people")}
      aria-labelledby="account-blocked-title"
      className="mt-6 border-t border-edge pt-5"
    >
      <h3 id="account-blocked-title" className="font-semibold">
        Blocked people
      </h3>
      <p className="mt-1 text-sm text-ink-dim">
        You stop hearing from people you block. OwnBase hides their messages, they never notify you,
        and your direct messages with them close. They are not told.
      </p>
      {blocked.length === 0 ? (
        <p className="mt-3 text-sm text-ink-faint">
          You have not blocked anyone. Block someone from their profile.
        </p>
      ) : (
        <ul aria-label="Blocked people" className="mt-2 divide-y divide-edge">
          {blocked.map((id) => (
            <BlockedRow key={id} userId={id} />
          ))}
        </ul>
      )}
    </section>
  );
}
