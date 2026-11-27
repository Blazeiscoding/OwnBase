import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { ApiError, selfMayInvite } from "@ownbase/client-core";
import {
  desktopLink,
  isAdministrator,
  mayManageInvite,
  pageLink,
  type Invite,
  type InviteStatus,
} from "@ownbase/protocol";
import { useCopy } from "../lib/useCopy.js";
import { failureText } from "../lib/failure.js";
import { serverAddress } from "../lib/deeplink.js";
import {
  DEFAULT_INVITE,
  INVITE_EXPIRY_CHOICES,
  INVITE_USE_CHOICES,
  describeExpiry,
  describeUses,
  onlyOnItsNetwork,
  reusableInvite,
} from "../lib/invites.js";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { Swap } from "./Motion.js";
import { BreakableAddress } from "./BreakableAddress.js";
import { Dialog } from "./Dialog.js";
import { useConfirm } from "./Confirm.js";
import { useShareableServer } from "./ShareableServer.js";
import { buttonClass } from "./Button.js";
import { QrCode } from "./QrCode.js";
import { InviteByEmail } from "./InviteByEmail.js";
import { Select } from "./Select.js";
import { useToast } from "./Toast.js";

/** What an invite's status means to the person looking at the list. */
const INVITE_STATUS: Record<InviteStatus, string> = {
  active: "Active",
  expired: "Expired",
  used_up: "Used up",
  revoked: "Revoked",
  creator_deactivated: "Creator deactivated",
  creator_not_permitted: "Creator can no longer invite",
};

const quietButton =
  "h-8 shrink-0 rounded-lg px-2.5 text-[13px] font-medium text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink";

/**
 * Invite people. It opens with a link ready to copy (UX-43): one this person
 * already made that still works like a new one, or a new one for a week and
 * any number of people. Other lengths and limits are a "Change" away, and a QR
 * code carries the link to a phone.
 *
 * `welcome` is the step that ends founding a workspace (UX-42): the same link,
 * said as the next thing to do, with what it takes to reach people elsewhere.
 *
 * `onShareOnline` opens Manage hosting on Share on the internet, offered when
 * this computer hosts the workspace and the link reaches only its network.
 */
export function InviteDialog(props: {
  onClose: () => void;
  welcome?: boolean;
  onShareOnline?: () => void;
}) {
  const client = useClient();
  const hostsHere = !!usePlatform().hosting;
  const confirm = useConfirm();
  const toast = useToast();
  const users = useWorkspace((s) => s.users);
  const selfId = useWorkspace((s) => s.self?.id);
  const self = useWorkspace((s) => s.self);
  const canInvite = useWorkspace(selfMayInvite);
  /** The workspace keeps inviting to its owner and admins (K23): members' codes stop working. */
  const adminsOnly = useWorkspace((s) => s.workspacePermissions.invitePeople === "admins");
  const [invite, setInvite] = useState<Invite | null>(null);
  /** Undefined until the first answer; null when the list could not be read. */
  const [invites, setInvites] = useState<Invite[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const [hours, setHours] = useState<number | null>(DEFAULT_INVITE.hours);
  const [maxUses, setMaxUses] = useState<number | null>(DEFAULT_INVITE.maxUses);
  const opened = useRef(false);
  const listRequest = useRef(0);
  const permissions = useMemo(
    () =>
      Object.values(users)
        .map((user) => `${user.id}:${user.role}:${user.canInvite}:${user.deactivated}`)
        .sort()
        .concat(adminsOnly ? ["admins-only"] : [])
        .join("|"),
    [users, adminsOnly],
  );
  const { copy, label } = useCopy();
  const shareable = useShareableServer();
  const addresses = [shareable.serverUrl, ...shareable.alternatives];
  const [chosenAddress, setChosenAddress] = useState<string | null>(null);
  const serverUrl =
    chosenAddress && addresses.includes(chosenAddress) ? chosenAddress : shareable.serverUrl;
  const host = serverAddress(serverUrl);
  const links = invite
    ? {
        browser: pageLink(serverUrl, { kind: "join", code: invite.code }),
        desktop: desktopLink(host, { kind: "join", code: invite.code }),
      }
    : null;
  // The list is fresher about uses than the answer that made the link.
  const shown = (invite && invites?.find((i) => i.code === invite.code)) || invite;

  const loadInvites = useCallback(async () => {
    const request = ++listRequest.current;
    const invites = await client.admin.invites();
    // The list is a convenience beside creating one; failing to load it
    // should not stop anyone inviting a colleague.
    if (request === listRequest.current) setInvites(invites instanceof ApiError ? null : invites);
  }, [client]);

  useEffect(() => {
    void loadInvites();
    return () => {
      listRequest.current += 1;
    };
  }, [loadInvites, permissions]);

  useEffect(() => {
    if (!canInvite) setInvite(null);
  }, [canInvite]);

  async function make(expiresInHours: number | null, uses: number | null) {
    setBusy(true);
    setError(null);
    const invite = await client.admin.createInvite({
      ...(expiresInHours !== null ? { expiresInHours } : {}),
      ...(uses !== null ? { maxUses: uses } : {}),
    });
    setBusy(false);
    if (invite instanceof ApiError) {
      setError(
        invite.code === "invite_permission_required"
          ? "An administrator must allow you to create invite codes."
          : failureText("Could not make an invite link.", invite, "Try again."),
      );
      return;
    }
    setInvite(invite);
    setChanging(false);
    void loadInvites();
  }

  // Once the list has answered, or failed to: show a link without being asked.
  const makeFirst = useEffectEvent(() => void make(DEFAULT_INVITE.hours, DEFAULT_INVITE.maxUses));
  useEffect(() => {
    if (!canInvite || opened.current || invites === undefined) return;
    opened.current = true;
    const kept = invites ? reusableInvite(invites, selfId) : null;
    if (kept) setInvite(kept);
    else makeFirst();
  }, [canInvite, invites, selfId]);

  async function copyLink(link: string) {
    if (await copy(link, "browser")) toast({ message: "Invite link copied.", kind: "success" });
  }

  async function revoke(code: string) {
    const go = await confirm({
      title: "Revoke this invite?",
      body: "Anyone who has not used it yet will not be able to join with it.",
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (!go) return;
    setError(null);
    const failed = await client.admin.revokeInvite(code);
    void loadInvites();
    if (!failed) {
      if (code === invite?.code) setInvite(null);
    } else if (failed.code === "network_error") {
      setError(
        "Could not confirm whether that invite was revoked. Check your connection before trying again.",
      );
    } else setError(failureText("That invite was not revoked.", failed, "Try again."));
  }

  return (
    <Dialog title={props.welcome ? "Invite your people" : "Invite people"} onClose={props.onClose}>
      <p className="mb-4 text-sm text-ink-dim">
        {!canInvite
          ? "To join, people need this workspace's address. If it takes invites only, they need an invite code too."
          : props.welcome
            ? `Your workspace is ready. Send this link to the people you want in it${
                shareable.localOnly ? "." : ", or let them scan the code with a phone."
              }`
            : "Send someone this link. It opens the workspace in their browser with the invite already filled in."}
      </p>
      {canInvite ? (
        shown && links ? (
          <div className="card-warm animate-pop-in mb-4 overflow-hidden rounded-xl">
            <div className="px-4 py-3">
              <div className="mb-1.5 text-[13px] font-medium text-ink-dim">Invite link</div>
              <div className="flex items-center justify-between gap-3">
                <code className="min-w-0 font-mono text-xs leading-5 text-ink">
                  <BreakableAddress text={links.browser} />
                </code>
                <button
                  onClick={() => void copyLink(links.browser)}
                  className={buttonClass("primary", "h-8 shrink-0 px-3 text-[13px]")}
                >
                  <Swap text>{label("Copy link", "Copied", "Copy failed", "browser")}</Swap>
                </button>
              </div>
              <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-faint">
                <span>
                  {describeExpiry(shown.expiresAt)} · {describeUses(shown.maxUses, shown.uses)}
                </span>
                <button
                  type="button"
                  aria-expanded={changing}
                  onClick={() => setChanging((open) => !open)}
                  className="rounded font-medium text-ink-dim underline decoration-ink-faint/60 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink"
                >
                  {changing ? "Keep this link" : "Change"}
                </button>
              </p>
              {changing && (
                <form
                  aria-label="New invite link"
                  className="mt-3 grid gap-3 rounded-lg border border-edge p-3 sm:grid-cols-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy) void make(hours, maxUses);
                  }}
                >
                  <Select
                    size="small"
                    label="Expires after"
                    value={String(hours)}
                    onChange={(event) =>
                      setHours(event.target.value === "null" ? null : Number(event.target.value))
                    }
                  >
                    {INVITE_EXPIRY_CHOICES.map((choice) => (
                      <option key={choice.label} value={String(choice.hours)}>
                        {choice.label}
                      </option>
                    ))}
                  </Select>
                  <Select
                    size="small"
                    label="Number of uses"
                    value={String(maxUses)}
                    onChange={(event) =>
                      setMaxUses(event.target.value === "null" ? null : Number(event.target.value))
                    }
                  >
                    {INVITE_USE_CHOICES.map((uses) => (
                      <option key={String(uses)} value={String(uses)}>
                        {uses === null ? "No limit" : uses === 1 ? "1 use" : `${uses} uses`}
                      </option>
                    ))}
                  </Select>
                  <button
                    type="submit"
                    aria-disabled={busy || undefined}
                    className={buttonClass("secondary", "h-8 text-[13px] sm:col-span-2")}
                  >
                    {busy ? "Making a link…" : "Make a new link"}
                  </button>
                </form>
              )}
            </div>
            {/* Right under the link, where a phone shows it without scrolling. */}
            <InviteByEmail onSent={() => void loadInvites()} />
            <div className="flex gap-4 border-t border-edge px-4 py-3">
              {!shareable.localOnly && (
                <QrCode value={links.browser} label="QR code for the invite link" size={104} />
              )}
              <div className="min-w-0 flex-1 space-y-2">
                {!shareable.localOnly && (
                  <p className="text-[12px] leading-5 text-ink-dim">
                    Scan it with a phone's camera to open the invite there.
                  </p>
                )}
                <div>
                  <div className="text-[12px] text-ink-faint">Invite code</div>
                  <div className="flex flex-wrap items-center justify-between gap-x-2">
                    <code className="font-mono text-[15px] font-semibold tracking-[0.2em] text-ink">
                      {shown.code}
                    </code>
                    <button onClick={() => void copy(shown.code, "code")} className={quietButton}>
                      <Swap text>{label("Copy code", "Copied", "Copy failed", "code")}</Swap>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div className="border-t border-edge px-4 py-3">
              <div className="mb-1.5 text-[12px] text-ink-faint">Desktop app link</div>
              <div className="flex items-center justify-between gap-3">
                <code className="min-w-0 font-mono text-xs leading-5 text-ink">
                  <BreakableAddress text={links.desktop} />
                </code>
                <button onClick={() => void copy(links.desktop, "desktop")} className={quietButton}>
                  <Swap text>{label("Copy desktop link", "Copied", "Copy failed", "desktop")}</Swap>
                </button>
              </div>
            </div>
          </div>
        ) : busy || invites === undefined ? (
          <p role="status" className="card-warm mb-4 rounded-xl p-4 text-sm text-ink-dim">
            Making an invite link…
          </p>
        ) : (
          <button
            onClick={() => void make(DEFAULT_INVITE.hours, DEFAULT_INVITE.maxUses)}
            className={buttonClass("primary", "mb-4 w-full")}
          >
            Make an invite link
          </button>
        )
      ) : (
        <p className="card-warm mb-4 rounded-xl p-3 text-sm text-ink-dim">
          Creating invite codes needs permission from an administrator. Ask one to allow it, or to
          invite the person for you.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 text-sm text-alert">
          {error}
        </p>
      )}
      {canInvite && props.onShareOnline && (onlyOnItsNetwork(serverUrl) || shareable.localOnly) ? (
        <div className="card-warm mb-4 flex items-center gap-3 rounded-xl px-4 py-3">
          <p className="min-w-0 flex-1 text-[13px] text-ink-dim">
            {shareable.localOnly
              ? "This link works only on this computer."
              : "This link works only on this computer's network."}{" "}
            Share the workspace on the internet so people at home or on mobile data can join too.
          </p>
          <button
            type="button"
            onClick={props.onShareOnline}
            className={buttonClass("secondary", "h-8 shrink-0 px-3 text-[13px]")}
          >
            Share on the internet
          </button>
        </div>
      ) : (
        props.welcome &&
        canInvite &&
        onlyOnItsNetwork(serverUrl) && (
          <p className="mb-4 text-sm text-ink-dim">
            {hostsHere
              ? "This link works for people on the same network as this computer. To let people elsewhere join, choose Manage under the workspace's name and share the workspace on the internet."
              : "This link works for people on the same network as the workspace's server."}
          </p>
        )
      )}
      <div className="card-warm rounded-xl px-4 py-3">
        <div className="mb-1.5 text-[13px] font-medium text-ink-dim">Server address</div>
        <div className="flex items-center justify-between gap-2">
          {addresses.length > 1 ? (
            <select
              aria-label="Address used in links"
              value={serverUrl}
              onChange={(e) => setChosenAddress(e.target.value)}
              className="h-8 min-w-0 rounded-lg border border-edge bg-raised px-2 font-mono text-[13px] text-ink"
            >
              {addresses.map((address) => (
                <option key={address} value={address}>
                  {serverAddress(address)}
                </option>
              ))}
            </select>
          ) : (
            <code className="min-w-0 font-mono text-[13px] text-ink">
              <BreakableAddress text={host} />
            </code>
          )}
          <button onClick={() => void copy(host, "host")} className={quietButton}>
            <Swap text>{label("Copy address", "Copied", "Copy failed", "host")}</Swap>
          </button>
        </div>
        {shareable.localOnly && (
          <p className="mt-2 text-xs text-ink-dim">
            This address reaches only this computer, so links made here will not work for anyone
            else. Open this workspace at its network or public address to invite people.
          </p>
        )}
      </div>
      {!props.welcome && invites && invites.length > 0 && (
        <div className="mt-6">
          <div className="mb-2 text-[13px] font-medium text-ink-dim">Invite codes</div>
          <ul className="max-h-60 space-y-1.5 overflow-y-auto" aria-label="Invite codes">
            {invites.map((inv) => {
              // A role change takes effect before a refreshed list returns.
              if (!mayManageInvite(self, inv)) return null;
              const author = users[inv.createdBy];
              const status =
                inv.status !== "revoked" && author?.deactivated
                  ? "creator_deactivated"
                  : inv.status !== "revoked" &&
                      (author?.canInvite === false ||
                        (adminsOnly && !isAdministrator(author?.role)))
                    ? "creator_not_permitted"
                    : inv.status;
              const creator =
                inv.createdBy === selfId ? "you" : (users[inv.createdBy]?.displayName ?? "someone");
              return (
                <li
                  key={inv.code}
                  className="flex items-center gap-3 rounded-xl border border-edge px-3 py-2 text-sm"
                >
                  {/* The details sit under the code so they wrap, never cut off. */}
                  <div className="min-w-0 flex-1">
                    <code className="block font-mono text-[13px] tracking-[0.15em] text-ink">
                      {inv.code}
                    </code>
                    <span className="block text-xs text-ink-faint">
                      by {creator} · {inv.uses}
                      {inv.maxUses !== null ? ` of ${inv.maxUses}` : ""} used
                      {inv.expiresAt !== null && status === "active"
                        ? ` · ${describeExpiry(inv.expiresAt).toLowerCase()}`
                        : ""}
                    </span>
                  </div>
                  <span
                    className={`flex shrink-0 items-center gap-1.5 text-xs ${status === "active" ? "text-online" : "text-ink-faint"}`}
                  >
                    {status === "active" && (
                      <span
                        aria-hidden="true"
                        className="fc-fill size-1.5 rounded-full bg-online"
                      />
                    )}
                    {INVITE_STATUS[status]}
                  </span>
                  {/* One that can no longer be used has nothing to revoke. */}
                  {status !== "revoked" && status !== "expired" && status !== "used_up" && (
                    <button
                      onClick={() => void revoke(inv.code)}
                      className="shrink-0 rounded-lg px-2 py-1 text-xs text-ink-dim transition-colors hover:bg-alert/10 hover:text-alert"
                      aria-label={`Revoke invite ${inv.code}`}
                    >
                      Revoke
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {props.welcome && (
        <div className="mt-5 flex justify-end">
          <button type="button" onClick={props.onClose} className={buttonClass("secondary")}>
            Done
          </button>
        </div>
      )}
    </Dialog>
  );
}
