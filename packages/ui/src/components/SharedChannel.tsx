import { useEffect, useId, useRef, useState } from "react";
import {
  CHANNEL_NAME_MAX,
  isAdministrator,
  type Channel,
  type SharedChannelLink,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { failureText } from "../lib/failure.js";
import { formatFull } from "../lib/format.js";
import { useCopy } from "../lib/useCopy.js";
import { buttonClass } from "./Button.js";
import { useConfirm } from "./Confirm.js";
import { Icon } from "./Icon.js";
import { TextField } from "./TextField.js";

/**
 * Shared channels (K32): a channel kept by two OwnBase workspaces, each with
 * its own copy and its own people. An owner or admin of one gets a share code
 * in Channel details; an owner or admin of the other pastes it in Workspace
 * settings → Shared channels.
 */

/** Why sharing could not start or go on, as a sentence. */
function sharingProblem(failure: string, err: ApiError): string {
  if (err.code === "no_public_url")
    return `${failure} This workspace needs a public address that the other workspace can reach. Get a public link in Manage hosting, or start the server with --public-url.`;
  if (err.code === "admin_only")
    return `${failure} Only the workspace's owner and admins can share channels.`;
  if (err.code === "name_taken") return `${failure} A channel here already has that name.`;
  return failureText(failure, err, "Try again.");
}

/** Whether the signed-in person is the owner or an admin. */
function useAdmin(): boolean {
  return useWorkspace((s) => isAdministrator(s.self?.role ?? null));
}

/**
 * Channel details → About: whether this channel is shared, and for owners
 * and admins, a share code or the way to stop sharing.
 */
export function ChannelSharing({ channel }: { channel: Channel }) {
  const client = useClient();
  const admin = useAdmin();
  const confirm = useConfirm();
  const { copy, label } = useCopy();
  const [code, setCode] = useState<{ code: string; expiresAt: number | null } | null>(null);
  const [link, setLink] = useState<SharedChannelLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const shared = channel.sharing && !channel.sharing.ended;

  // Owners and admins need the link to stop it, or to see a code still out.
  useEffect(() => {
    if (!admin) return;
    let active = true;
    void client.admin.sharedChannels().then((links) => {
      if (!active || links instanceof ApiError) return;
      setLink(links.find((l) => l.channelId === channel.id && l.state !== "ended") ?? null);
    });
    return () => {
      active = false;
    };
  }, [client, admin, channel.id, channel.sharing?.ended, channel.sharing?.workspace]);

  async function makeCode() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await client.admin.shareChannel(channel.id);
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError)
      return setProblem(sharingProblem("No share code was made.", answer));
    setLink(answer.link);
    setCode({ code: answer.code, expiresAt: answer.link.codeExpiresAt });
  }

  async function stop() {
    if (!link || busy) return;
    const yes = await confirm({
      title: shared
        ? `Stop sharing #${channel.name} with ${channel.sharing!.workspace}?`
        : "Withdraw the share code?",
      body: shared
        ? "Both workspaces keep the messages they have. New messages stay in the workspace they were sent in."
        : "The code stops working. You can make a new one at any time.",
      confirmLabel: shared ? "Stop sharing" : "Withdraw code",
      destructive: true,
    });
    if (!yes || !alive.current) return;
    setBusy(true);
    setProblem(null);
    const answer = await client.admin.stopSharedChannel(link.id);
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError)
      return setProblem(failureText("Sharing was not stopped.", answer, "Try again."));
    setLink(null);
    setCode(null);
  }

  if (channel.sharing?.ended)
    return (
      <div className="rounded-lg border border-edge p-3 text-sm text-ink-dim">
        This channel was shared with <bdi>{channel.sharing.workspace}</bdi>. Both workspaces kept
        the messages from that time.
      </div>
    );

  if (shared)
    return (
      <div className="space-y-2 rounded-lg border border-edge p-3 text-sm">
        <p className="flex items-start gap-2">
          <Icon name="link" size={14} className="mt-0.5 shrink-0 text-ink-dim" />
          <span>
            Shared with <bdi className="font-medium">{channel.sharing!.workspace}</bdi>. Each
            workspace keeps its own copy and its own people. Calls and polls aren&apos;t available
            here yet.
          </span>
        </p>
        {admin && link && (
          <button
            type="button"
            disabled={busy}
            className={buttonClass("quiet")}
            onClick={() => void stop()}
          >
            Stop sharing
          </button>
        )}
        {problem && (
          <p role="alert" className="text-alert">
            {problem}
          </p>
        )}
      </div>
    );

  if (!admin || channel.archived) return null;

  const shown = code ?? null;
  return (
    <div className="space-y-2 rounded-lg border border-edge p-3 text-sm">
      <p className="font-medium text-ink">Share with another workspace</p>
      <p className="text-ink-dim">
        Work in this channel with people from another OwnBase workspace. Each workspace keeps its
        own copy and its own people. Messages sent before sharing stay here only.
      </p>
      {shown ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              readOnly
              aria-label="Share code"
              value={shown.code}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-lg border border-edge bg-ground px-3 py-2 font-mono text-[13px]"
            />
            <button
              type="button"
              className={buttonClass("primary")}
              onClick={() => void copy(shown.code)}
            >
              {label("Copy code", "Copied", "Not copied")}
            </button>
          </div>
          <p className="text-[13px] text-ink-dim">
            Send it to an owner or admin of the other workspace. They paste it in Workspace settings
            → Shared channels. It works once
            {shown.expiresAt ? `, until ${formatFull(shown.expiresAt)}` : ""}.
          </p>
        </>
      ) : link?.state === "invited" ? (
        <p className="text-[13px] text-ink-dim">
          A share code is waiting to be used
          {link.codeExpiresAt ? ` until ${formatFull(link.codeExpiresAt)}` : ""}. A new code
          replaces it.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-disabled={busy || undefined}
          className={buttonClass(shown ? "secondary" : "primary")}
          onClick={() => void makeCode()}
        >
          {busy
            ? "Making a code…"
            : shown || link?.state === "invited"
              ? "Make a new code"
              : "Get a share code"}
        </button>
        {link?.state === "invited" && (
          <button
            type="button"
            disabled={busy}
            className={buttonClass("quiet")}
            onClick={() => void stop()}
          >
            Withdraw code
          </button>
        )}
      </div>
      {problem && (
        <p role="alert" className="text-alert">
          {problem}
        </p>
      )}
    </div>
  );
}

/** How a link stands, in a few words. */
function stateWords(link: SharedChannelLink): string {
  switch (link.state) {
    case "invited":
      return link.codeExpiresAt
        ? `Code waiting to be used, until ${formatFull(link.codeExpiresAt)}`
        : "Code waiting to be used";
    case "joining":
      return "Joining";
    case "active":
      return link.waiting > 0
        ? `Shared. ${link.waiting === 1 ? "1 change" : `${link.waiting} changes`} waiting to reach the other workspace.`
        : "Shared";
    case "ended":
      return link.endedAt ? `Stopped ${formatFull(link.endedAt)}` : "Stopped";
  }
}

/**
 * Workspace settings → Shared channels: joining a channel another workspace
 * shared by its code, and every channel shared or offered, with how each
 * stands and a way to stop it.
 */
export function SharedChannelSettings() {
  const client = useClient();
  const confirm = useConfirm();
  const channels = useWorkspace((s) => s.channels);
  const id = useId();
  const [links, setLinks] = useState<SharedChannelLink[] | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<"public" | "private">("private");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);
  const alive = useRef(true);

  async function load() {
    const answer = await client.admin.sharedChannels();
    if (!alive.current) return;
    if (answer instanceof ApiError)
      setLoadProblem(
        failureText("The shared channels could not be loaded.", answer, "Try again later."),
      );
    else setLinks(answer);
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  async function join(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    if (!code.trim() || !name.trim())
      return setProblem("Paste the share code and choose a name for the channel here.");
    setBusy(true);
    setProblem(null);
    setJoined(null);
    const answer = await client.admin.acceptSharedChannel({
      code: code.trim(),
      name: name.trim(),
      type,
    });
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError) {
      if (answer.code === "bad_code")
        return setProblem("That is not a share code. Copy the whole code and paste it again.");
      return setProblem(sharingProblem("The channel was not joined.", answer));
    }
    setCode("");
    setName("");
    setJoined(
      `#${answer.channel.name} is now shared with ${answer.link.peerName}. It is in your sidebar.`,
    );
    void load();
  }

  async function stop(link: SharedChannelLink) {
    const channel = link.channelId ? channels[link.channelId] : undefined;
    const yes = await confirm({
      title:
        link.state === "active"
          ? `Stop sharing ${channel ? `#${channel.name}` : "this channel"} with ${link.peerName}?`
          : "Withdraw the share code?",
      body:
        link.state === "active"
          ? "Both workspaces keep the messages they have. New messages stay in the workspace they were sent in."
          : "The code stops working. You can make a new one in the channel's details.",
      confirmLabel: link.state === "active" ? "Stop sharing" : "Withdraw code",
      destructive: true,
    });
    if (!yes || !alive.current) return;
    const answer = await client.admin.stopSharedChannel(link.id);
    if (!alive.current) return;
    if (answer instanceof ApiError)
      return setProblem(failureText("Sharing was not stopped.", answer, "Try again."));
    void load();
  }

  return (
    <section aria-label="Shared channels" className="space-y-6">
      <p className="text-sm text-ink-dim">
        Work in a channel with people from another OwnBase workspace. Each workspace keeps its own
        copy and its own people, who stay in that channel only. Both workspaces need an address the
        other can reach. Calls and polls aren&apos;t available in shared channels yet.
      </p>

      <form onSubmit={(event) => void join(event)} noValidate className="space-y-3">
        <h3 className="text-sm font-medium text-ink">Join a channel another workspace shared</h3>
        <TextField
          label="Share code"
          hint="An owner or admin of the other workspace gets it from the channel's details."
          value={code}
          readOnly={busy}
          inputClassName="font-mono"
          onChange={(e) => {
            setCode(e.target.value);
            setProblem(null);
          }}
        />
        <TextField
          label="Name in this workspace"
          value={name}
          maxLength={CHANNEL_NAME_MAX}
          readOnly={busy}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
        />
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[13px] font-medium text-ink-dim">Who here can see it</legend>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="radio"
              name={`${id}-type`}
              className="mt-1"
              checked={type === "private"}
              onChange={() => setType("private")}
            />
            <span>
              Private
              <span className="block text-[13px] text-ink-dim">
                Only you at first. Add people from the channel&apos;s details.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="radio"
              name={`${id}-type`}
              className="mt-1"
              checked={type === "public"}
              onChange={() => setType("public")}
            />
            <span>
              Public
              <span className="block text-[13px] text-ink-dim">
                Anyone in this workspace can find and join it.
              </span>
            </span>
          </label>
        </fieldset>
        <button type="submit" aria-disabled={busy || undefined} className={buttonClass("primary")}>
          {busy ? "Joining…" : "Join channel"}
        </button>
        {problem && (
          <p role="alert" className="text-sm text-alert">
            {problem}
          </p>
        )}
        <p role="status" className="text-sm text-ink-dim empty:hidden">
          {joined ?? ""}
        </p>
      </form>

      <div className="space-y-2">
        <h3 className="text-sm font-medium text-ink">Channels shared with other workspaces</h3>
        {loadProblem ? (
          <p role="alert" className="text-sm text-alert">
            {loadProblem}
          </p>
        ) : !links ? (
          <p className="text-sm text-ink-faint">Loading…</p>
        ) : links.length === 0 ? (
          <p className="text-sm text-ink-faint">
            None yet. To share one, open its details and choose Get a share code.
          </p>
        ) : (
          <ul className="divide-y divide-edge rounded-lg border border-edge">
            {links.map((link) => {
              const channel = link.channelId ? channels[link.channelId] : undefined;
              return (
                <li key={link.id} className="flex flex-wrap items-start gap-3 p-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="text-ink">
                      <bdi>{channel ? `#${channel.name}` : "A channel"}</bdi>
                      {link.peerName && (
                        <span className="text-ink-dim">
                          {" "}
                          with <bdi>{link.peerName}</bdi>
                        </span>
                      )}
                    </p>
                    <p className="text-[13px] text-ink-dim">{stateWords(link)}</p>
                    {link.state === "active" && link.lastError && (
                      <p className="mt-1 flex items-start gap-1.5 text-[13px] text-alert">
                        <Icon name="alert" size={13} className="mt-0.5 shrink-0" />
                        <span>
                          {link.lastError}
                          {link.lastErrorAt ? ` (${formatFull(link.lastErrorAt)})` : ""} It tries
                          again on its own.
                        </span>
                      </p>
                    )}
                  </div>
                  {(link.state === "active" || link.state === "invited") && (
                    <button
                      type="button"
                      className={buttonClass("quiet")}
                      onClick={() => void stop(link)}
                    >
                      {link.state === "active" ? "Stop sharing" : "Withdraw code"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
