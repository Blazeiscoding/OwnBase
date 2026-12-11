import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import {
  CHANNEL_DESCRIPTION_MAX,
  CHANNEL_NAME_MAX,
  CHANNEL_TOPIC_MAX,
  channelPermissions,
  canRemoveChannelMember,
  canSetChannelManager,
  DEFAULT_CHANNEL_PREFS,
  holdersInWords,
  isDirect,
  isRoom,
  SLOWMODE_CHOICES,
  slowmodeEvery,
  type Channel,
  type ID,
  type NotifyLevel,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { useToast } from "./Toast.js";
import { setMuted } from "../lib/conversationChoices.js";
import { useTabs } from "../lib/useTabs.js";
import { Avatar } from "./Avatar.js";
import { Dialog } from "./Dialog.js";
import { inputClass, TextField } from "./TextField.js";
import { ListStatus } from "./ListStatus.js";
import { buttonClass } from "./Button.js";
import { Menu, type MenuItem } from "./Menu.js";
import { Icon } from "./Icon.js";
import { AddPeople } from "./AddPeople.js";
import { GroupPicker } from "./GroupPicker.js";
import { ChannelSharing } from "./SharedChannel.js";
import { NOTIFY_LEVELS, notifyLevelLabel } from "../lib/notifyLevels.js";

type Tab = "about" | "members" | "notifications";
const TABS: readonly Tab[] = ["about", "members", "notifications"];

/**
 * Why a change to the channel did not happen, in words. The server's refusals
 * carry a code and, often, no message of their own, so without this the
 * dialog showed "name_taken" or "Failed to fetch".
 */
function channelError(err: ApiError, fallback: string): string {
  if (err.status === 0) return `${fallback} Check your connection and try again.`;
  switch (err.code) {
    case "name_taken":
      return "Another channel already has that name.";
    case "invalid_request":
      return "Check the name, topic and description, then try again.";
    case "channel_management_required":
      return "Only the person who made this channel, its managers and workspace admins can change it.";
    case "channel_invite_forbidden":
      return "You cannot add people to this channel.";
    case "channel_removal_forbidden":
      return "You cannot remove this person from this channel.";
    case "channel_manager_assignment_forbidden":
      return "You cannot change who manages this channel.";
    case "channel_membership_required":
      return "They need to be a member of this channel first.";
    case "channel_archived":
      return "This channel is archived. Reopen it first.";
    case "channel_not_found":
      return "This conversation is no longer available to you.";
    default:
      return fallback;
  }
}

/** A conversation's own levels, named as the account's default names them, said of it. */
const LEVELS: { value: NotifyLevel; label: string; hint: string }[] = NOTIFY_LEVELS.map((l) => ({
  ...l,
  hint:
    l.value === "all"
      ? "Whenever anyone posts here."
      : l.value === "nothing"
        ? "Never notify me about this conversation."
        : l.hint,
}));

/** Channel topic and description, plus who's in it. */
export function ChannelDetailsDialog(props: {
  channelId: ID;
  /** The tab it opens on: Members, to add someone, from a private channel's row. */
  initialTab?: Tab;
  onClose: () => void;
  onLeft: () => void;
  onOpenProfile: (userId: ID) => void;
  onChangeParticipants: (memberIds: ID[]) => void;
}) {
  const client = useClient();
  const channel = useWorkspace((s) => s.channels[props.channelId]);
  const users = useWorkspace((s) => s.users);
  const presence = useWorkspace((s) => s.presence);
  const self = useWorkspace((s) => s.self);
  const selfId = self?.id;
  const membership = useWorkspace((s) => props.channelId in s.memberships);
  const [tab, setTab] = useState<Tab>(props.initialTab ?? "about");
  const tabs = useTabs({ label: "Channel details", tabs: TABS, selected: tab, onSelect: setTab });
  const [memberIds, setMemberIds] = useState<ID[]>([]);
  const [topic, setTopic] = useState(channel?.topic ?? "");
  const [name, setName] = useState(channel?.name ?? "");
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [description, setDescription] = useState(channel?.description ?? "");
  /** What the last Save did, said quietly under it until something is changed. */
  const [aboutNote, setAboutNote] = useState<"saved" | "unchanged" | null>(null);
  /** What is wrong with the name, said under it once the form is sent. */
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [membersError, setMembersError] = useState(false);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [membersAttempt, setMembersAttempt] = useState(0);
  const [removingId, setRemovingId] = useState<ID | null>(null);
  const [membersLoading, setMembersLoading] = useState(true);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [managerChange, setManagerChange] = useState<{ userId: ID; manager: boolean } | null>(null);
  const fieldId = useId();

  useEffect(() => {
    let active = true;
    setMembersLoading(true);
    void client.channelMembers(props.channelId).then((ids) => {
      if (!active) return;
      setMembersLoading(false);
      if (ids instanceof ApiError) {
        setMembersError(true);
        return;
      }
      setMemberIds(ids);
      setMembersLoaded(true);
      setMembersError(false);
    });
    return () => {
      active = false;
    };
  }, [client, props.channelId, membersAttempt]);

  if (!channel) return null;
  const room = isRoom(channel.type);
  const permissions = channelPermissions(self ?? undefined, channel, !!membership);
  const changed =
    name.trim() !== channel.name || topic !== channel.topic || description !== channel.description;

  // Save always answers: sent with no name, it says so under the name; sent
  // unchanged, it says there is nothing to save rather than writing the same
  // details to everyone in the channel again.
  async function saveAbout(e: React.SubmitEvent) {
    e.preventDefault();
    if (!permissions.manage || busy) return;
    setError(null);
    setAboutNote(null);
    if (!name.trim()) {
      setNameProblem("Give the channel a name.");
      nameField.current?.focus();
      return;
    }
    setNameProblem(null);
    if (!changed) {
      setAboutNote("unchanged");
      return;
    }
    setBusy(true);
    const refused = await client.updateChannel(props.channelId, {
      name: name.trim(),
      topic,
      description,
    });
    setBusy(false);
    if (!refused) setAboutNote("saved");
    // A name in use belongs to the name; anything else to the whole form.
    else if (refused.code === "name_taken") {
      setNameProblem(channelError(refused, ""));
      nameField.current?.focus();
    } else setError(channelError(refused, "Could not save channel details."));
  }

  async function addMember(userId: ID): Promise<boolean> {
    if (!permissions.invite || busy) return false;
    setBusy(true);
    setError(null);
    const refused = await client.addToChannel(props.channelId, userId);
    setBusy(false);
    if (refused) {
      const name = users[userId]?.displayName;
      setError(
        channelError(refused, name ? `Could not add ${name}.` : "Could not add this person."),
      );
      return false;
    }
    setMemberIds((prev) => [...new Set([...prev, userId])]);
    return true;
  }

  async function setArchived(archived: boolean) {
    if (!permissions.manage || busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.updateChannel(props.channelId, { archived });
    setBusy(false);
    if (!refused) setConfirmArchive(false);
    else
      setError(
        channelError(
          refused,
          archived ? "Could not archive the channel." : "Could not reopen the channel.",
        ),
      );
  }

  /**
   * Makes it an announcement channel, or opens it to everyone again (K23),
   * and chooses the groups that also post in it (K33).
   */
  async function setWhoCanPost(change: { whoCanPost: "everyone" | "managers"; postGroups?: ID[] }) {
    if (!permissions.manage || busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.updateChannel(props.channelId, change);
    setBusy(false);
    if (refused) setError(channelError(refused, "Could not change who can post."));
  }

  /** Slows the channel to one message per person every so often, or stops (K24). */
  async function setSlowmode(slowmodeSeconds: (typeof SLOWMODE_CHOICES)[number]) {
    if (!permissions.manage || busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.updateChannel(props.channelId, { slowmodeSeconds });
    setBusy(false);
    if (refused) setError(channelError(refused, "Could not change slowmode."));
  }

  async function removeMember(userId: ID) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.removeFromChannel(props.channelId, userId);
    setBusy(false);
    if (refused) {
      setError(channelError(refused, "Could not remove this person."));
      return;
    }
    setMemberIds((ids) => ids.filter((id) => id !== userId));
    setRemovingId(null);
  }

  async function changeManager(userId: ID, manager: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.setChannelManager(props.channelId, userId, manager);
    setBusy(false);
    if (refused) setError(channelError(refused, "Could not change channel manager."));
    else setManagerChange(null);
  }

  async function leave() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const refused = await client.leaveChannel(props.channelId);
    setBusy(false);
    if (!refused) props.onLeft();
    else
      setError(
        channelError(refused, room ? "Could not leave channel." : "Could not leave conversation."),
      );
  }

  const notMembers = Object.values(users).filter(
    (u) => !memberIds.includes(u.id) && !u.deactivated && !u.isBot && !u.remote,
  );

  return (
    <Dialog title={room ? `#${channel.name}` : "Conversation"} onClose={props.onClose} width={480}>
      <UnsavedGuard dirty={changed && permissions.manage && !busy} what="channel changes" />
      {error && (
        <p role="alert" className="mb-3 text-sm text-alert">
          {error}
        </p>
      )}
      <div {...tabs.listProps} className="mb-4 flex gap-1 rounded-lg bg-ground p-1">
        {TABS.map((t) => (
          <button
            key={t}
            {...tabs.tabProps(t)}
            className={`flex-1 rounded-md px-3 py-1.5 text-sm font-medium capitalize transition-colors ${
              tab === t ? "bg-lifted text-ink" : "text-ink-dim hover:text-ink"
            }`}
          >
            {t === "members"
              ? membersLoaded
                ? `Members (${memberIds.length})`
                : "Members"
              : t === "notifications"
                ? "Notifications"
                : "About"}
          </button>
        ))}
      </div>

      {/* Tall enough for the tallest tab, so switching tabs does not resize the dialog. */}
      <div {...tabs.panelProps} className="sm:min-h-[424px]">
        {tab === "notifications" ? (
          <NotificationSettings channelId={props.channelId} />
        ) : tab === "about" ? (
          room ? (
            <form onSubmit={(e) => void saveAbout(e)} noValidate className="space-y-3">
              {permissions.manage ? (
                <>
                  <TextField
                    ref={nameField}
                    label="Channel name"
                    error={nameProblem}
                    value={name}
                    required
                    maxLength={CHANNEL_NAME_MAX}
                    readOnly={busy}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameProblem(null);
                      setAboutNote(null);
                    }}
                  />
                  <AboutFields
                    fieldId={fieldId}
                    busy={busy}
                    topic={topic}
                    description={description}
                    onTopic={(value) => {
                      setTopic(value);
                      setAboutNote(null);
                    }}
                    onDescription={(value) => {
                      setDescription(value);
                      setAboutNote(null);
                    }}
                  />
                </>
              ) : (
                // Words to read rather than fields that look editable but are not.
                <>
                  <dl className="space-y-3 text-sm">
                    <AboutLine term="Channel name">
                      <bdi>#{channel.name}</bdi>
                    </AboutLine>
                    <AboutLine term="Topic">{channel.topic || null}</AboutLine>
                    <AboutLine term="Description">{channel.description || null}</AboutLine>
                    {channel.whoCanPost === "managers" && (
                      <AboutLine term="Who can post">
                        <PostersInWords channel={channel} />. Everyone can reply in threads.
                      </AboutLine>
                    )}
                    {!!channel.slowmodeSeconds && (
                      <AboutLine term="Slowmode">
                        One message every {slowmodeEvery(channel.slowmodeSeconds)}.
                      </AboutLine>
                    )}
                  </dl>
                  <p className="text-[13px] text-ink-faint">
                    Only the person who made this channel, its managers and workspace admins can
                    change these details.
                  </p>
                </>
              )}
              <div className="flex flex-wrap items-center gap-3">
                {/* Never off until something changes: sent as it is, it says so. */}
                {permissions.manage && (
                  <button
                    type="submit"
                    aria-disabled={busy || undefined}
                    className={buttonClass("primary")}
                  >
                    {busy ? "Saving…" : "Save changes"}
                  </button>
                )}
                {membership && channel.name !== "general" && !confirmLeave && (
                  <button
                    type="button"
                    disabled={busy}
                    // A public channel can be joined again; a private one only
                    // by invitation, so leaving it asks first.
                    onClick={() =>
                      channel.type === "private" ? setConfirmLeave(true) : void leave()
                    }
                    // As tall as Save changes beside it; red only when pointed at.
                    className="btn-shape inline-flex h-9 items-center justify-center border border-edge px-3.5 text-sm font-medium text-ink-dim hover:border-alert hover:text-alert disabled:opacity-40"
                  >
                    Leave channel
                  </button>
                )}
              </div>
              <p role="status" className="text-[13px] text-ink-dim empty:hidden">
                {aboutNote === "saved"
                  ? "Saved."
                  : aboutNote === "unchanged"
                    ? "Nothing to save. The name, topic and description have not changed."
                    : ""}
              </p>
              {confirmLeave && channel.type === "private" && (
                <div className="rounded-lg border border-edge p-3 text-sm">
                  <p className="mb-2">
                    Leave #{channel.name}? It is private, so you will not see its messages or join
                    its call until someone in it invites you back.
                  </p>
                  <ConfirmPair
                    label="Confirm leave"
                    busy={busy}
                    onConfirm={() => void leave()}
                    onCancel={() => setConfirmLeave(false)}
                  />
                </div>
              )}
              {permissions.manage && !channel.archived && (
                <WhoCanPost
                  channel={channel}
                  busy={busy}
                  onChange={(change) => void setWhoCanPost(change)}
                />
              )}
              {permissions.manage && !channel.archived && (
                <Slowmode
                  seconds={channel.slowmodeSeconds ?? 0}
                  busy={busy}
                  onChange={(seconds) => void setSlowmode(seconds)}
                />
              )}
              {channel.type !== "dm" && channel.type !== "group_dm" && (
                <ChannelSharing channel={channel} />
              )}
              {/* Only for someone who can archive, or once it is archived: an
                explanation with nothing to press under it reads as broken. */}
              {(permissions.manage || channel.archived) && (
                <div className="rounded-lg border border-edge p-3 text-sm">
                  <p className="mb-2 text-ink-dim">
                    {channel.archived
                      ? "This channel is archived. You can still read it, but no one can post or reply until someone reopens it."
                      : "Archiving stops new messages and keeps the history and drafts. Scheduled messages wait until someone reopens the channel."}
                  </p>
                  {permissions.manage &&
                    (channel.archived ? (
                      <button
                        type="button"
                        disabled={busy}
                        className={buttonClass("primary")}
                        onClick={() => void setArchived(false)}
                      >
                        Reopen channel
                      </button>
                    ) : confirmArchive ? (
                      <div>
                        <p className="mb-2">Archive #{channel.name} for everyone?</p>
                        <ConfirmPair
                          label="Confirm archive"
                          busy={busy}
                          onConfirm={() => void setArchived(true)}
                          onCancel={() => setConfirmArchive(false)}
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        className="text-alert underline"
                        onClick={() => setConfirmArchive(true)}
                      >
                        Archive channel
                      </button>
                    ))}
                </div>
              )}
            </form>
          ) : (
            <p className="py-4 text-center text-sm text-ink-faint">
              Direct conversations have no topic to set.
            </p>
          )
        ) : tab === "members" ? (
          <div>
            {!room && membership && (
              <div className="mb-3 text-sm">
                <p className="mb-2 text-ink-dim">
                  Changing who is in it starts a conversation with the people you choose. The
                  messages so far stay here.
                </p>
                <button
                  disabled={busy || membersLoading || membersError}
                  className={buttonClass("primary")}
                  onClick={() => props.onChangeParticipants(memberIds)}
                >
                  Change participants
                </button>
              </div>
            )}
            {channel.type === "group_dm" && membership && (
              <div className="mb-3 text-sm">
                {confirmLeave ? (
                  <>
                    <p className="mb-2 text-ink-dim">
                      Leave this group conversation? You will no longer see its messages or join its
                      call. The others still can. Starting a new conversation with the same people
                      will not bring these messages back.
                    </p>
                    <ConfirmPair
                      label="Confirm leave"
                      busy={busy}
                      onConfirm={() => void leave()}
                      onCancel={() => setConfirmLeave(false)}
                    />
                  </>
                ) : (
                  <button
                    className="text-alert underline"
                    disabled={busy}
                    onClick={() => setConfirmLeave(true)}
                  >
                    Leave group conversation
                  </button>
                )}
              </div>
            )}
            <div className="mb-2 flex justify-end">
              <button
                disabled={membersLoading || busy}
                onClick={() => setMembersAttempt((n) => n + 1)}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink disabled:opacity-40"
              >
                <Icon name="refresh" size={12} />
                Refresh members
              </button>
            </div>
            <ListStatus
              loading={membersLoading}
              placeholder={!membersLoaded}
              loadingLabel="Loading members…"
              error={
                membersError ? "Could not load members. Check your connection and try again." : null
              }
              onRetry={() => setMembersAttempt((n) => n + 1)}
              empty={
                membersLoaded && !membersError && memberIds.length === 0
                  ? "No members showed up. Press Refresh members to check again."
                  : null
              }
            />
            <ul
              aria-label="Channel members"
              aria-busy={membersLoading}
              className="mb-4 max-h-[260px] space-y-0.5 overflow-y-auto"
            >
              {memberIds.map((id) => {
                const u = users[id];
                const manager = channel.managerIds?.includes(id) ?? false;
                const canManage =
                  channel.managerIds !== undefined &&
                  canSetChannelManager(self ?? undefined, u, channel, !!membership, !manager);
                const canRemove = canRemoveChannelMember(
                  self ?? undefined,
                  u,
                  channel,
                  !!membership,
                );
                // What can be done to someone is in one menu at the end of their row,
                // as in People, rather than two links under every name.
                const actions: MenuItem[] = [
                  ...(canManage
                    ? [
                        {
                          id: "manager",
                          label: manager ? "Remove manager role" : "Make channel manager",
                          icon: "user" as const,
                          onSelect: () => {
                            setRemovingId(null);
                            setManagerChange({ userId: id, manager: !manager });
                          },
                        },
                      ]
                    : []),
                  ...(canRemove
                    ? [
                        {
                          id: "remove",
                          label: `Remove from ${room ? `#${channel.name}` : "this conversation"}`,
                          icon: "trash" as const,
                          destructive: true,
                          section: canManage ? (true as const) : undefined,
                          onSelect: () => {
                            setManagerChange(null);
                            setRemovingId(id);
                          },
                        },
                      ]
                    : []),
                ];
                return (
                  <li key={id}>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => props.onOpenProfile(id)}
                        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-ink/[0.05]"
                      >
                        <Avatar user={u} size={28} />
                        <span className="min-w-0 flex-1 truncate text-sm">
                          {u?.displayName ?? "unknown"}
                          {id === selfId && <span className="text-ink-faint"> (you)</span>}
                          {id === channel.creatorId && (
                            <span className="ml-2 text-xs text-ink-faint">Creator</span>
                          )}
                          {manager && (
                            <span className="ml-2 text-xs text-copper">Channel manager</span>
                          )}
                        </span>
                        {u?.statusEmoji && <span>{u.statusEmoji}</span>}
                        <span
                          className={`size-2 rounded-full ${
                            presence[id] === "online" ? "bg-online" : "bg-edge"
                          }`}
                        />
                      </button>
                      {actions.length > 0 ? (
                        <Menu
                          label={`Actions for ${u?.displayName ?? "unknown"}`}
                          items={actions}
                          disabled={busy || membersLoading || membersError}
                          width={280}
                          triggerClassName="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.06] hover:text-ink disabled:opacity-40"
                        />
                      ) : (
                        <span aria-hidden="true" className="size-8 shrink-0" />
                      )}
                    </div>
                    {managerChange?.userId === id && (
                      <div className="mb-2 mt-1 rounded-lg border border-edge p-3 text-sm">
                        <p className="mb-2">
                          {managerChange.manager
                            ? `Make ${u?.displayName} a manager of #${channel.name}? They can edit, rename and archive this channel and remove members. They cannot make anyone else a manager.`
                            : `Remove ${u?.displayName}'s manager role? They stay a member of this channel.`}
                        </p>
                        <ConfirmPair
                          label="Confirm role change"
                          destructive={!managerChange.manager}
                          busy={busy}
                          disabled={membersLoading || membersError}
                          onConfirm={() => void changeManager(id, managerChange.manager)}
                          onCancel={() => setManagerChange(null)}
                        />
                      </div>
                    )}
                    {removingId === id && (
                      <div className="mb-2 mt-1 rounded-lg border border-edge p-3 text-sm">
                        <p className="mb-2">
                          Remove {u?.displayName} from #{channel.name}?{" "}
                          {channel.type === "public"
                            ? "They can still read this public channel and join it again."
                            : "They will not see this private channel or join its call until someone invites them back."}{" "}
                          Their messages stay.
                        </p>
                        <ConfirmPair
                          label="Confirm removal"
                          busy={busy}
                          disabled={membersLoading || membersError}
                          onConfirm={() => void removeMember(id)}
                          onCancel={() => setRemovingId(null)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {permissions.invite && !membersLoading && !membersError && notMembers.length > 0 && (
              <AddPeople
                candidates={notMembers}
                where={room ? `#${channel.name}` : "the conversation"}
                disabled={busy}
                // eslint-disable-next-line jsx-a11y/no-autofocus -- opened on Members, the dialog starts in the box that finds people to add
                autoFocus={props.initialTab === "members"}
                onAdd={addMember}
              />
            )}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

function NotificationSettings({ channelId }: { channelId: ID }) {
  const client = useClient();
  const toast = useToast();
  const direct = useWorkspace((s) => isDirect(s.channels[channelId]?.type));
  // Select the stored value only — a fallback object built inside the selector
  // would be a new reference every render and spin the store subscription.
  const stored = useWorkspace((s) => s.prefs[channelId]);
  const prefs = stored ?? DEFAULT_CHANNEL_PREFS;
  const write = useWorkspace((s) => s.prefsWrites[channelId]);
  // A refused star or mute says so in a notice; this speaks for the level only.
  const failed = write?.failed && ("notifyLevel" in write.failed || "notifyChosen" in write.failed);
  // A conversation not set on its own follows the account's default (v53).
  const notifyDefault = useWorkspace((s) => s.notifyDefault);
  const following = prefs.notifyChosen === false;
  const options: { value: NotifyLevel | "default"; label: string; hint: string }[] = [
    {
      value: "default",
      label: "Use my default",
      hint: `Now: ${notifyLevelLabel(notifyDefault).toLowerCase()}. Change it in Account settings, under Notifications.`,
    },
    ...LEVELS,
  ];
  const isChosen = (value: NotifyLevel | "default") =>
    value === "default" ? following : !following && prefs.notifyLevel === value;

  return (
    <div className="space-y-4">
      {failed ? (
        <div role="alert" className="rounded-lg border border-alert/40 bg-alert/10 p-3 text-sm">
          <p>
            Your notification choice was not saved. This shows the setting the workspace still has.{" "}
            <button
              type="button"
              onClick={() => client.retryChannelPrefs(channelId)}
              className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
            >
              Try again
            </button>
          </p>
        </div>
      ) : (
        <p role="status" aria-live="polite" className="sr-only">
          {write?.saving ? "Saving…" : ""}
        </p>
      )}
      <fieldset className="space-y-1.5" disabled={prefs.muted}>
        <legend className="mb-1.5 text-[13px] font-semibold text-ink">Notify me about</legend>
        {options.map((level) => (
          <label
            key={level.value}
            className={`flex cursor-pointer gap-2.5 rounded-lg border px-3 py-2.5 transition-colors ${
              isChosen(level.value)
                ? "border-copper bg-copper/10"
                : "border-edge hover:border-ink-faint"
            } ${prefs.muted ? "cursor-not-allowed opacity-50" : ""}`}
          >
            <input
              type="radio"
              name="notify-level"
              checked={isChosen(level.value)}
              // A refused choice shows beside the channel with a retry (prefsWrites).
              onChange={() =>
                void client.setChannelPrefs(
                  channelId,
                  level.value === "default"
                    ? { notifyChosen: false }
                    : { notifyLevel: level.value },
                )
              }
              className="mt-0.5 accent-copper"
            />
            <span>
              <span className="block text-sm font-medium">{level.label}</span>
              <span className="block text-xs text-ink-faint">{level.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-edge px-3 py-2.5">
        <input
          type="checkbox"
          checked={prefs.muted}
          onChange={(e) =>
            setMuted(
              client,
              toast,
              { id: channelId, noun: direct ? "conversation" : "channel" },
              e.target.checked,
            )
          }
          className="mt-0.5 accent-copper"
        />
        <span>
          <span className="block text-sm font-medium">Mute this channel</span>
          <span className="block text-xs text-ink-faint">
            It stays in your sidebar but never notifies you, and unread messages don't stand out.
          </span>
        </span>
      </label>
    </div>
  );
}

/** A channel's topic and description, as its managers edit them. */
function AboutFields(props: {
  fieldId: string;
  busy: boolean;
  topic: string;
  description: string;
  onTopic: (value: string) => void;
  onDescription: (value: string) => void;
}) {
  return (
    <>
      <TextField
        label="Topic"
        maxLength={CHANNEL_TOPIC_MAX}
        value={props.topic}
        readOnly={props.busy}
        onChange={(e) => props.onTopic(e.target.value)}
        placeholder="What's this channel about right now?"
      />
      <div>
        <label
          htmlFor={`${props.fieldId}-description`}
          className="mb-1.5 block text-[13px] font-medium text-ink-dim"
        >
          Description
        </label>
        <textarea
          dir="auto"
          id={`${props.fieldId}-description`}
          maxLength={CHANNEL_DESCRIPTION_MAX}
          value={props.description}
          readOnly={props.busy}
          onChange={(e) => props.onDescription(e.target.value)}
          rows={3}
          placeholder="The longer story, shown to anyone who opens the channel."
          className={inputClass("regular", "resize-none")}
        />
      </div>
    </>
  );
}

/** One of a channel's details for someone who may read but not change them. */
/**
 * "Channel managers, admins and @comms": who posts in an announcement
 * channel (K33). A guest is shown no groups, so is told only that some do.
 */
function PostersInWords({ channel }: { channel: Channel }) {
  const groups = useWorkspace((s) => s.userGroups);
  const ids = channel.postGroups ?? [];
  const handles = ids.flatMap((id) => (groups[id] ? [`@${groups[id].handle}`] : []));
  if (handles.length < ids.length) handles.push("some groups");
  const words = holdersInWords(["channel managers", "admins"], handles);
  return <>{words[0]!.toUpperCase() + words.slice(1)}</>;
}

/**
 * Who posts in the channel's own timeline, for those who manage it (K23):
 * everyone, its managers and admins, or them and chosen groups (K33).
 * Choosing groups changes nothing until one is ticked.
 */
function WhoCanPost(props: {
  channel: Channel;
  busy: boolean;
  onChange: (change: { whoCanPost: "everyone" | "managers"; postGroups?: ID[] }) => void;
}) {
  const id = useId();
  const [picking, setPicking] = useState(false);
  const postGroups = props.channel.postGroups ?? [];
  const current =
    props.channel.whoCanPost !== "managers" && !picking
      ? "everyone"
      : picking || postGroups.length > 0
        ? "groups"
        : "managers";
  const choices = [
    { value: "everyone", label: "Everyone" },
    { value: "managers", label: "Channel managers and admins" },
    { value: "groups", label: "Channel managers, admins and chosen groups" },
  ] as const;
  function choose(value: (typeof choices)[number]["value"]) {
    setPicking(value === "groups");
    if (value === "everyone") props.onChange({ whoCanPost: "everyone" });
    else if (value === "managers")
      props.onChange({
        whoCanPost: "managers",
        ...(postGroups.length > 0 ? { postGroups: [] } : {}),
      });
  }
  return (
    <fieldset
      className="rounded-lg border border-edge p-3 text-sm"
      aria-describedby={`${id}-hint`}
      disabled={props.busy}
    >
      <legend className="px-1 text-[13px] font-medium text-ink-dim">Who can post</legend>
      <div className="flex flex-col gap-1.5">
        {choices.map((choice) => (
          <label key={choice.value} className="flex cursor-pointer items-center gap-2 text-ink">
            <input
              type="radio"
              name={id}
              checked={current === choice.value}
              onChange={() => choose(choice.value)}
              className="accent-[var(--color-copper)]"
            />
            {choice.label}
          </label>
        ))}
      </div>
      {current === "groups" && (
        <div className="mt-2.5">
          <GroupPicker
            label="Groups that can post"
            chosen={postGroups}
            disabled={props.busy}
            onChange={(groups) => props.onChange({ whoCanPost: "managers", postGroups: groups })}
          />
        </div>
      )}
      <p id={`${id}-hint`} className="mt-2 text-[13px] text-ink-faint">
        With channel managers and admins, it becomes an announcement channel. Everyone else can
        still react and reply in threads, and apps added to it can post. People in the groups you
        choose can post too, except guests.
      </p>
    </fieldset>
  );
}

/** How long each person waits between messages, for those who manage the channel (K24). */
function Slowmode(props: {
  seconds: number;
  busy: boolean;
  onChange: (seconds: (typeof SLOWMODE_CHOICES)[number]) => void;
}) {
  const id = useId();
  return (
    <div className="rounded-lg border border-edge p-3 text-sm">
      <label className="flex flex-wrap items-center justify-between gap-2 text-[13px] font-medium text-ink-dim">
        Slowmode
        <select
          value={props.seconds}
          disabled={props.busy}
          aria-describedby={`${id}-hint`}
          onChange={(event) =>
            props.onChange(Number(event.target.value) as (typeof SLOWMODE_CHOICES)[number])
          }
          className="rounded border border-edge bg-ground px-2 py-1 font-normal text-ink"
        >
          {SLOWMODE_CHOICES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds === 0
                ? "Off"
                : seconds < 60
                  ? `${seconds} s`
                  : seconds < 3600
                    ? `${seconds / 60} min`
                    : `${seconds / 3600} h`}
            </option>
          ))}
        </select>
      </label>
      <p id={`${id}-hint`} className="mt-2 text-[13px] text-ink-faint">
        Each person waits this long between messages, and between replies in each thread. Channel
        managers and admins do not wait.
      </p>
    </div>
  );
}

function AboutLine({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="mb-1 text-[13px] font-medium text-ink-dim">{term}</dt>
      <dd dir="auto" className="whitespace-pre-wrap break-words text-ink">
        {children ?? <span className="text-ink-faint">None yet</span>}
      </dd>
    </div>
  );
}

/**
 * The two buttons under an "Are you sure?" line: the action, red when it
 * takes something away, and a quiet Cancel beside it.
 */
function ConfirmPair(props: {
  label: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy: boolean;
  /** Off for a change that takes nothing away, such as a new role. */
  destructive?: boolean;
  /** Also held off while what it acts on is still loading. */
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        disabled={props.busy || props.disabled}
        className={buttonClass(props.destructive === false ? "primary" : "danger")}
        onClick={props.onConfirm}
      >
        {props.label}
      </button>
      <button
        type="button"
        disabled={props.busy}
        className={buttonClass("quiet")}
        onClick={props.onCancel}
      >
        Cancel
      </button>
    </div>
  );
}
