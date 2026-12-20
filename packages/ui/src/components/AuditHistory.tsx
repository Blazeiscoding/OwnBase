import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  EXPERIMENTAL_FEATURE_NAMES,
  holdersInWords,
  isExperimentalFeature,
  slowmodeEvery,
  type AuditEntry,
  type ExperimentalFeature,
  type GifProvider,
  type ID,
  type User,
} from "@ownbase/protocol";
import { GIF_PROVIDER_NAMES } from "@ownbase/protocol/gifProviders";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { formatDay, formatTime, possessive } from "../lib/format.js";
import { ListStatus, useKeepsFocus } from "./ListStatus.js";

/**
 * One entry as a sentence an administrator would say. Names are looked up at
 * the moment of reading, so a renamed person reads under their current name;
 * the record itself keeps only ids.
 */
export function describeAuditEntry(
  entry: AuditEntry,
  users: Record<ID, User>,
  selfId: ID | undefined,
): string {
  const name = (id: string | null | undefined, fallback: string) =>
    !id ? fallback : id === selfId ? "you" : (users[id]?.displayName ?? fallback);
  const d = entry.details;
  // An entry nobody signed in made: the host's, or a part of the server that
  // names itself, such as SCIM provisioning (P10).
  const actor =
    entry.actorId !== null
      ? capitalise(name(entry.actorId, "Someone"))
      : typeof d.by === "string" && d.by
        ? capitalise(d.by)
        : "The host";
  const target = name(entry.targetId, "an account");
  const app = typeof entry.details.name === "string" ? entry.details.name : "an app";
  // Each detail read defensively: an entry written by a newer server, or one
  // missing a field, should read as a shorter sentence rather than "undefined".
  const has = (key: string) => typeof d[key] === "string" || typeof d[key] === "number";
  const at = (key: string, before: string) => (has(key) ? `${before}${d[key]}` : "");

  switch (entry.action) {
    case "user.role_changed":
      return has("from") && has("to")
        ? `${actor} changed ${possessive(target)} role from ${d.from} to ${d.to}`
        : `${actor} changed ${possessive(target)} role`;
    case "user.deactivated":
      return `${actor} deactivated ${target}`;
    case "user.reactivated":
      return `${actor} reactivated ${target}`;
    case "user.password_reset":
      return `${actor} reset ${possessive(target)} password`;
    case "user.password_reset_by_email":
      return `${actor} set a new password with a link sent by email`;
    case "user.two_step_reset":
      return `${actor} turned off ${possessive(target)} two-step sign-in`;
    case "report.resolved": {
      // How many reports it settled, and what was done (E12); never what it said.
      const reports =
        typeof d.reports === "number" && d.reports > 1 ? `${d.reports} reports` : "a report";
      return d.resolution === "dismiss"
        ? `${actor} dismissed ${reports} about ${possessive(target)} message`
        : `${actor} removed ${possessive(target)} message after ${reports}`;
    }
    case "user.invite_permission_granted":
      return `${actor} let ${target} invite people`;
    case "user.invite_permission_removed":
      return `${actor} stopped ${target} from inviting people`;
    case "account.recovered":
      return `The host recovered ${possessive(target)} account from the server's command line${
        d.madeOwner ? " and made them the owner" : ""
      }${d.twoStepCleared ? `${d.madeOwner ? "," : ""} and turned off their two-step sign-in` : ""}`;
    case "workspace.ownership_transferred":
      return `${actor} handed the workspace over to ${target}`;
    case "workspace.renamed":
      return has("to")
        ? `${actor} renamed the workspace${at("from", " from ")} to ${d.to}`
        : `${actor} renamed the workspace`;
    case "workspace.access_policy_changed":
      return typeof d.to === "string" && d.to in WHO_CAN_JOIN
        ? `${actor} changed who can join to ${WHO_CAN_JOIN[d.to]}`
        : `${actor} changed who can join`;
    case "workspace.icon_changed":
      return d.change === "removed"
        ? `${actor} removed the workspace's icon`
        : `${actor} changed the workspace's icon`;
    case "workspace.link_previews_changed":
      return d.to === false
        ? `${actor} turned off link previews`
        : `${actor} turned on link previews`;
    case "workspace.gifs_changed":
      // Which provider, by the name settings give it (K21); never the key.
      return typeof d.provider === "string" && d.provider in GIF_PROVIDER_NAMES
        ? `${actor} set GIFs to come from ${GIF_PROVIDER_NAMES[d.provider as GifProvider]}`
        : d.provider === null
          ? `${actor} turned off GIFs`
          : `${actor} changed the GIF settings`;
    case "workspace.ai_changed":
      // Which model and where (K30); never the key, only whether it changed.
      return d.enabled === false
        ? `${actor} turned off AI`
        : has("model") && has("host")
          ? `${actor} set AI to use ${d.model} at ${d.host}${d.keyChanged ? " with a new key" : ""}${
              typeof d.notesHost === "string"
                ? `, with call notes written down at ${d.notesHost}`
                : ""
            }`
          : `${actor} changed the AI settings`;
    case "workspace.ai_tested":
      // Where the test went (K30), and whether the saved key went with it.
      return has("host")
        ? `${actor} tested AI at ${d.host}${d.savedKey ? " with the saved key" : ""}`
        : `${actor} tested the AI settings`;
    case "workspace.emoji_adding_changed":
      return d.adminsOnly === true
        ? `${actor} kept adding emoji to admins`
        : `${actor} let every member add emoji`;
    case "workspace.experimental_changed": {
      // Each experimental feature that changed, with what it is now.
      const changes = Object.entries(d).filter(
        (entry): entry is [ExperimentalFeature, boolean] =>
          isExperimentalFeature(entry[0]) && typeof entry[1] === "boolean",
      );
      const [only] = changes;
      return changes.length === 1 && only
        ? `${actor} turned ${only[1] ? "on" : "off"} the experimental ${EXPERIMENTAL_FEATURE_NAMES[only[0]]}`
        : `${actor} changed the experimental features`;
    }
    case "workspace.permissions_changed": {
      // Each permission changed, by who holds it now (K23).
      const said = (holders: string) =>
        Object.entries(PERMISSION_WORDS)
          .filter(([name]) => d[name] === holders)
          .map(([, words]) => words);
      const admins = said("admins");
      const everyone = said("everyone");
      // Groups as their handles when it changed, "@leads, @ops" (K33).
      const byGroups = [
        ...new Set(
          Object.keys(PERMISSION_WORDS)
            .map((name) => d[name])
            .filter((holders): holders is string => typeof holders === "string")
            .filter((holders) => holders.startsWith("@")),
        ),
      ];
      const parts = [
        ...(admins.length > 0 ? [`let only owners and admins ${listed(admins)}`] : []),
        ...byGroups.map(
          (handles) =>
            `let only ${holdersInWords(["owners", "admins"], handles.split(", "))} ${listed(said(handles))}`,
        ),
        ...(everyone.length > 0 ? [`let everyone ${listed(everyone)}`] : []),
      ];
      return parts.length > 0
        ? `${actor} ${parts.join(", and ")}`
        : `${actor} changed the workspace's permissions`;
    }
    case "workspace.message_rules_changed": {
      // What changed (K25): how many words came and went, never which.
      const count = (key: string) =>
        typeof d[key] === "number" ? `${d[key]} word${d[key] === 1 ? "" : "s"}` : null;
      const added = count("wordsAdded");
      const removed = count("wordsRemoved");
      const parts = [
        ...(added ? [`added ${added}`] : []),
        ...(removed ? [`removed ${removed}`] : []),
        ...(d.wordAction === "flag" ? ["set listed words to be sent and reported"] : []),
        ...(d.wordAction === "block" ? ["set listed words to stop a message"] : []),
        ...(d.linksFromMembersOnly === true ? ["kept links to members"] : []),
        ...(d.linksFromMembersOnly === false ? ["let guests send links"] : []),
        ...(typeof d.maxMentions === "number"
          ? [`limited mentions to ${d.maxMentions} a message`]
          : []),
        ...(d.maxMentions === null ? ["removed the limit on mentions"] : []),
        ...(d.appsFollowRules === true ? ["checked apps' messages too"] : []),
        ...(d.appsFollowRules === false ? ["stopped checking apps' messages"] : []),
      ];
      return parts.length > 0
        ? `${actor} changed the message rules: ${listed(parts)}`
        : `${actor} changed the message rules`;
    }
    case "message.blocked_by_rule": {
      // Which rule and where, never the words (K25).
      const why = typeof d.rule === "string" ? RULE_WORDS[d.rule] : undefined;
      return `A message rule stopped a message from ${name(entry.actorId, "someone")}${
        has("name") ? ` in #${d.name}` : ""
      }${why ? `: ${why}` : ""}`;
    }
    case "user.timed_out": {
      // How long and why, as the admin gave them (K24).
      const long = typeof d.seconds === "number" ? TIMEOUT_WORDS[d.seconds] : undefined;
      const why = typeof d.reason === "string" && d.reason ? `: “${d.reason}”` : "";
      return `${actor} timed out ${target}${long ? ` for ${long}` : ""}${why}`;
    }
    case "user.timeout_ended":
      return `${actor} ended ${possessive(target)} time out`;
    case "channel.slowmode_changed": {
      const channel = has("name") ? `#${d.name}` : "a channel";
      return typeof d.to === "number" && d.to > 0
        ? `${actor} set slowmode in ${channel} to one message every ${slowmodeEvery(d.to)}`
        : `${actor} turned off slowmode in ${channel}`;
    }
    case "channel.share_code_made":
      return `${actor} made a code to share ${has("name") ? `#${d.name}` : "a channel"} with another workspace`;
    case "channel.share_joined":
      return `${actor} joined ${has("name") ? `#${d.name}` : "a channel"}${
        has("workspace") ? `, shared by ${d.workspace}` : ", shared by another workspace"
      }`;
    case "channel.share_stopped": {
      const channel = has("name") ? `#${d.name}` : "a channel";
      const other = has("workspace") ? String(d.workspace) : "the other workspace";
      return d.by === "peer"
        ? `${other} stopped sharing ${channel}`
        : `${actor} stopped sharing ${channel} with ${other}`;
    }
    case "workspace.welcome_changed":
      return d.enabled === true
        ? `${actor} turned on the welcome message`
        : `${actor} turned off the welcome message`;
    case "emoji.added":
      return has("name") ? `${actor} added the emoji :${d.name}:` : `${actor} added an emoji`;
    case "emoji.removed":
      return has("name") ? `${actor} removed the emoji :${d.name}:` : `${actor} removed an emoji`;
    case "group.created":
      return `${actor} made the group ${groupOf(d)}${has("members") ? ` with ${people(d.members)}` : ""}`;
    case "group.updated": {
      const group = groupOf(d);
      const done = [
        ...(has("previousHandle") ? [`renamed the group @${d.previousHandle} to ${group}`] : []),
        ...(has("added") ? [`added ${people(d.added)}`] : []),
        ...(has("removed") ? [`removed ${people(d.removed)}`] : []),
      ];
      if (done.length === 0) return `${actor} changed the group ${group}`;
      // Who came and went reads as of the group, named once.
      if (!has("previousHandle")) done[0] = `${done[0]} ${has("added") ? "to" : "from"} ${group}`;
      const last = done.pop()!;
      return `${actor} ${done.length > 0 ? `${done.join(", ")} and ${last}` : last}`;
    }
    case "group.deleted":
      return `${actor} deleted the group ${groupOf(d)}`;
    case "workspace.copy_made":
      return `${actor} made a copy of the workspace to download`;
    case "workspace.copy_downloaded":
      return `${actor} downloaded a copy of the workspace`;
    case "app.created":
      return `${actor} created the app ${app}`;
    case "app.deleted":
      return `${actor} deleted the app ${app}`;
    case "app.token_replaced":
      return `${actor} replaced ${possessive(app)} bot token`;
    case "app.signing_secret_replaced":
      return `${actor} replaced ${possessive(app)} signing secret`;
    case "app.signing_secret_shown":
      return `${actor} looked at ${possessive(app)} signing secret`;
    case "app.interactivity_url_changed":
      return d.cleared
        ? `${actor} turned off ${possessive(app)} buttons and forms`
        : `${actor} changed where ${possessive(app)} buttons and forms go${at("host", ", to ")}`;
    case "app.scopes_changed": {
      // Scope names, as the app's own documentation gives them (E18c).
      const allowed = typeof d.added === "string" && d.added ? `allowed ${d.added}` : "";
      const taken = typeof d.removed === "string" && d.removed ? `took away ${d.removed}` : "";
      const what = [allowed, taken].filter(Boolean).join(" and ");
      return `${actor} changed what ${app} may do${what ? `: ${what}` : ""}`;
    }
    case "app.app_token_replaced":
      return `${actor} made a new app-level token for ${app}`;
    case "app.app_token_revoked":
      return `${actor} took away ${possessive(app)} app-level token`;
    case "app.receive_changed":
      return d.receive === "socket"
        ? `${actor} switched ${app} to Socket Mode`
        : `${actor} switched ${app} to receiving at its URLs`;
    case "webhook.created":
      return `${actor} added a webhook for ${app}`;
    case "webhook.url_replaced":
      return `${actor} replaced a webhook URL for ${app}`;
    case "webhook.deleted":
      return `${actor} removed a webhook from ${app}`;
    case "command.created":
      return `${actor} added ${has("command") ? d.command : "a command"} to ${app}${at("host", ", calling ")}`;
    case "command.deleted":
      return `${actor} removed ${typeof d.command === "string" ? d.command : "a command"} from ${app}`;
    case "subscription.created":
      return `${actor} started sending events to ${app}${at("host", " at ")}`;
    case "subscription.retried":
      return has("retried")
        ? `${actor} retried ${d.retried} failed ${d.retried === 1 ? "delivery" : "deliveries"} for ${app}`
        : `${actor} retried failed deliveries for ${app}`;
    case "subscription.deleted":
      return `${actor} stopped sending events to ${app}${at("host", " at ")}`;
    case "invite.created":
      return `${actor} created an invite code`;
    case "invite.revoked":
      return `${actor} revoked an invite code`;
    case "invite.emailed":
      return `${actor} sent an invite link by email`;
    case "extension.action":
      return typeof d.did === "string" && d.did
        ? `${actor} ${d.did}`
        : `${actor} changed an Enterprise setting`;
  }
}

/** Who may join, as the record's sentences say it. */
const WHO_CAN_JOIN: Record<string, string> = {
  invite_only: "people with an invite",
  account_required: "anyone who creates an account",
  guest_allowed: "anyone, guests included",
};

/** How long a time out was given for, by its seconds (K24). */
const TIMEOUT_WORDS: Record<number, string> = {
  3600: "an hour",
  86_400: "a day",
  604_800: "a week",
};

/** Why a message rule stopped a message (K25). */
const RULE_WORDS: Record<string, string> = {
  word: "it had a word the workspace does not allow",
  links: "a guest sent a link",
  mentions: "it mentioned too many people",
};

/** What each workspace permission lets someone do, as the record's sentences say it. */
const PERMISSION_WORDS: Record<string, string> = {
  createPublicChannels: "create public channels",
  createPrivateChannels: "create private channels",
  notifyChannel: "use @channel and @here",
  invitePeople: "invite people",
};

/** "a", "a and b", "a, b and c". */
function listed(items: string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** A user group as an entry names it: by the handle it had then. */
function groupOf(details: AuditEntry["details"]): string {
  return typeof details.handle === "string" ? `@${details.handle}` : "a group";
}

function people(count: unknown): string {
  return count === 1 ? "1 person" : `${String(count)} people`;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * What administrators have changed, for a workspace that has to be able to say
 * who deactivated someone or replaced an app's token. Closed until asked for:
 * it is something looked up, not something to read every time.
 */
export function AuditHistory() {
  const client = useClient();
  const users = useWorkspace((s) => s.users);
  const selfId = useWorkspace((s) => s.self?.id);
  const section = useRef<HTMLElement>(null);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"initial" | "page" | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (open) section.current?.focus({ preventScroll: true });
  }, [open]);

  async function load(before?: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const page = await client.admin.audit(before);
    inFlight.current = false;
    if (!alive.current) return;
    setBusy(false);
    if (page instanceof ApiError) {
      setError(before ? "page" : "initial");
      return;
    }
    setEntries((current) => {
      if (!before || !current) return page.entries;
      const seen = new Set(current.map((entry) => entry.id));
      return [...current, ...page.entries.filter((entry) => !seen.has(entry.id))];
    });
    setCursor(page.nextCursor);
    setError(null);
  }

  if (!open) {
    return (
      <button
        onClick={() => {
          setOpen(true);
          void load();
        }}
        className="mt-3 text-[12px] text-ink-faint underline transition-colors hover:text-ink"
      >
        Show recent changes
      </button>
    );
  }

  return (
    <section ref={section} tabIndex={-1} className="mt-4 outline-none" aria-label="Recent changes">
      <div className="mb-2 text-[13px] font-medium text-ink-dim">Recent changes</div>
      <ListStatus
        loading={busy}
        placeholder={entries === null}
        loadingLabel={entries === null ? "Loading recent changes…" : "Loading older changes…"}
        error={
          error === "initial"
            ? "Could not load recent changes. Check your connection and try again."
            : error === "page"
              ? "Could not load older changes. Try again."
              : null
        }
        onRetry={error === "initial" ? () => void load() : undefined}
        empty={entries?.length === 0 && !cursor && !error ? "No changes yet." : null}
      />
      {entries && entries.length > 0 && (
        <ul aria-busy={busy} className="max-h-64 space-y-1 overflow-y-auto text-[13px]">
          {entries.map((entry) => (
            <li key={entry.id} className="flex gap-3 rounded px-1 py-1">
              <span className="min-w-0 flex-1 text-ink-dim">
                {describeAuditEntry(entry, users, selfId)}
              </span>
              <time
                dateTime={new Date(entry.at).toISOString()}
                className="shrink-0 text-[11px] text-ink-faint"
              >
                {formatDay(entry.at)} {formatTime(entry.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex gap-3">
        {cursor && (
          <PaginationButton
            busy={busy}
            home={section}
            onClick={() => void load(cursor)}
            label={error === "page" ? "Retry older changes" : "Show older changes"}
          />
        )}
      </div>
    </section>
  );
}

/** Keep keyboard focus in the history section when the final page removes this button. */
function PaginationButton({
  busy,
  home,
  onClick,
  label,
}: {
  busy: boolean;
  home: RefObject<HTMLElement | null>;
  onClick: () => void;
  label: string;
}) {
  const button = useKeepsFocus<HTMLButtonElement>(home);
  return (
    <button
      ref={button}
      type="button"
      aria-disabled={busy || undefined}
      onClick={() => {
        if (!busy) onClick();
      }}
      className="text-[12px] text-ink-faint underline transition-colors hover:text-ink aria-disabled:opacity-40"
    >
      {label}
    </button>
  );
}
