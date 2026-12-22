import { useId, useMemo, useRef, useState } from "react";
import {
  GROUP_COLORS,
  HANDLE_MAX,
  HANDLE_MIN,
  holderGroups,
  isHandle,
  isRoom,
  WORKSPACE_PERMISSIONS,
  USER_GROUP_DESCRIPTION_MAX,
  USER_GROUP_NAME_MAX,
  RESERVED_HANDLES,
  type Channel,
  type GroupColor,
  type ID,
  type User,
  type UserGroup,
  type WorkspacePermission,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { failureText } from "../lib/failure.js";
import { groupSize } from "../lib/userGroups.js";
import { AddPeople } from "./AddPeople.js";
import { Avatar } from "./Avatar.js";
import { buttonClass } from "./Button.js";
import { useConfirm } from "./Confirm.js";
import { Dialog, DialogScroll } from "./Dialog.js";
import { EmptyState } from "./EmptyState.js";
import { GroupDot } from "./GroupDot.js";
import { Icon } from "./Icon.js";
import { Menu } from "./Menu.js";
import { inputClass, TextField } from "./TextField.js";

/** What the window shows: the list, or one group being made or changed. */
type View = { kind: "list" } | { kind: "new" } | { kind: "edit"; group: UserGroup };

/**
 * User groups (J13), for admins: a list of them, and a view of its own for
 * making or changing one. Mentioning a group notifies its people who are in
 * the conversation, so the list says how many each holds.
 */
export function GroupsDialog({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<View>({ kind: "list" });
  const [notice, setNotice] = useState<string | null>(null);
  const title =
    view.kind === "list"
      ? "Groups"
      : view.kind === "new"
        ? "New group"
        : `Edit @${view.group.handle}`;
  return (
    <Dialog title={title} onClose={onClose} width={560} ownScroll>
      {view.kind === "list" ? (
        <DialogScroll>
          <GroupList
            notice={notice}
            onNotice={setNotice}
            onOpen={(next) => {
              setNotice(null);
              setView(next);
            }}
          />
        </DialogScroll>
      ) : (
        <GroupForm
          group={view.kind === "edit" ? view.group : null}
          onDone={(said) => {
            setNotice(said);
            setView({ kind: "list" });
          }}
        />
      )}
    </Dialog>
  );
}

function GroupList({
  notice,
  onNotice,
  onOpen,
}: {
  notice: string | null;
  onNotice: (said: string | null) => void;
  onOpen: (view: View) => void;
}) {
  const client = useClient();
  const confirm = useConfirm();
  const groups = useWorkspace((s) => s.userGroups);
  const users = useWorkspace((s) => s.users);
  const permissions = useWorkspace((s) => s.workspacePermissions);
  const channels = useWorkspace((s) => s.channels);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sorted = useMemo(
    () => Object.values(groups).sort((a, b) => a.name.localeCompare(b.name)),
    [groups],
  );

  async function remove(group: UserGroup) {
    const holds = groupHolds(group, permissions, channels);
    const go = await confirm({
      title: `Delete @${group.handle}?`,
      body: `${holds ? `@${group.handle} can ${holds}. Deleting it takes that away. ` : ""}It holds ${groupSize(group)}. Messages that mention it keep the words @${group.handle}, and mentioning it notifies nobody from now on.`,
      confirmLabel: "Delete group",
      destructive: true,
    });
    if (!go) return;
    setBusy(true);
    setError(null);
    onNotice(null);
    const failed = await client.settings.deleteUserGroup(group.id);
    setBusy(false);
    if (failed) setError(failureText(`@${group.handle} was not deleted.`, failed));
    else onNotice(`Deleted @${group.handle}.`);
  }

  const newGroup = { label: "New group", run: () => onOpen({ kind: "new" }) };

  return (
    <>
      {notice && (
        <p role="status" className="mb-3 rounded-lg bg-online/10 p-3 text-sm text-online">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded-lg bg-alert/10 p-3 text-sm text-alert">
          {error}
        </p>
      )}
      {sorted.length === 0 ? (
        <EmptyState icon="members" action={newGroup}>
          <p className="text-sm font-medium text-ink">No groups yet</p>
          <p className="mt-1 text-sm text-ink-dim">
            A group lets anyone mention several people at once, such as @design. Only those in the
            conversation are notified.
          </p>
        </EmptyState>
      ) : (
        <>
          <div className="mb-3 flex items-start justify-between gap-3">
            <p className="text-sm text-ink-dim">
              Mention a group, such as @design, to notify everyone in it who is in the conversation.
            </p>
            <button
              type="button"
              className={buttonClass("primary", "shrink-0")}
              onClick={newGroup.run}
            >
              New group
            </button>
          </div>
          <ul className="space-y-0.5">
            {sorted.map((group) => {
              const faces = group.memberIds
                .map((id) => users[id])
                .filter((user): user is User => !!user && !user.deactivated)
                .slice(0, 4);
              return (
                <li
                  key={group.id}
                  className="group/row flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-ink/[0.04]"
                >
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onOpen({ kind: "edit", group })}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <span className="sr-only">Edit </span>
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink/[0.07] text-ink-dim">
                      <Icon name="members" size={16} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium text-ink">
                        <GroupDot color={group.color} />
                        <span className="truncate">{group.name}</span>
                      </span>
                      <span className="block truncate text-[11px] text-ink-faint">
                        <span className="font-mono">@{group.handle}</span>
                        {` · ${groupSize(group)}`}
                        {group.description ? ` · ${group.description}` : ""}
                      </span>
                    </span>
                    {faces.length > 0 && (
                      <span aria-hidden="true" className="hidden shrink-0 items-center sm:flex">
                        {faces.map((user, i) => (
                          <span key={user.id} className={i > 0 ? "-ml-1.5" : ""}>
                            <span className="block rounded-full ring-2 ring-raised">
                              <Avatar user={user} size={22} />
                            </span>
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  <Menu
                    label={`Actions for @${group.handle}`}
                    disabled={busy}
                    items={[
                      {
                        id: "edit",
                        label: "Edit group",
                        onSelect: () => onOpen({ kind: "edit", group }),
                      },
                      {
                        id: "delete",
                        label: "Delete group",
                        destructive: true,
                        onSelect: () => void remove(group),
                      },
                    ]}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

/** A handle made from a name until someone types one: "Design ops" is design-ops. */
export function handleFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-._]+$/, "")
    .slice(0, HANDLE_MAX);
}

/**
 * What is wrong with a handle, said before Save: its form, or who has it. The
 * client knows every person (an admin's snapshot holds them all) and every
 * group, so a taken one is found as it is typed. The server checks again.
 */
export function handleProblem(
  handle: string,
  users: Record<ID, User>,
  groups: Record<ID, UserGroup>,
  ownId: ID | null,
): string | null {
  if (!handle) return "Give the group a handle, the word people type after @.";
  if (!isHandle(handle))
    return `Use ${HANDLE_MIN} to ${HANDLE_MAX} lowercase letters, digits, dots, dashes or underscores, starting with a letter or digit.`;
  if (RESERVED_HANDLES.includes(handle))
    return `@${handle} already means everyone in a conversation. Choose another.`;
  const person = Object.values(users).find((user) => user.handle === handle);
  if (person) return `@${handle} is ${person.displayName}'s handle. Choose another.`;
  const group = Object.values(groups).find((g) => g.handle === handle && g.id !== ownId);
  if (group) return `@${handle} is the group ${group.name}. Choose another.`;
  return null;
}

const PERMISSION_VERBS: Record<WorkspacePermission, string> = {
  createPublicChannels: "create public channels",
  createPrivateChannels: "create private channels",
  notifyChannel: "use @channel and @here",
  invitePeople: "invite people",
};

/** "a, b and c". */
const listed = (items: readonly string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/**
 * What a group's people may do because of it (K33), said after "can", or null
 * when it holds nothing: the permissions that name it and the channels it
 * posts in. Deleting the group takes them away.
 */
export function groupHolds(
  group: UserGroup,
  permissions: Record<WorkspacePermission, Parameters<typeof holderGroups>[0]>,
  channels: Record<ID, Channel>,
): string | null {
  const things = WORKSPACE_PERMISSIONS.filter((name) =>
    holderGroups(permissions[name]).includes(group.id),
  ).map((name) => PERMISSION_VERBS[name]);
  const posting = Object.values(channels)
    .filter((channel) => channel.postGroups?.includes(group.id))
    .map((channel) => `#${channel.name}`)
    .sort();
  if (posting.length > 0) things.push(`post in ${listed(posting)}`);
  return things.length > 0 ? listed(things) : null;
}

const COLOR_NAMES: Record<GroupColor, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

/** A group's colour (K33): none, or one of the fixed set, each a swatch. */
function ColorChoice({
  value,
  onChange,
}: {
  value: GroupColor | null;
  onChange: (color: GroupColor | null) => void;
}) {
  const name = useId();
  const choices: (GroupColor | null)[] = [null, ...GROUP_COLORS];
  return (
    <fieldset>
      <legend className="mb-2 text-[13px] font-medium text-ink-dim">Colour</legend>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((color) => {
          const chosen = value === color;
          return (
            <label
              key={color ?? "none"}
              title={color ? COLOR_NAMES[color] : "No colour"}
              className={`flex size-8 cursor-pointer items-center justify-center rounded-full border-2 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-copper ${
                chosen ? "border-ink" : "border-transparent hover:border-edge"
              }`}
            >
              <input
                type="radio"
                name={name}
                checked={chosen}
                onChange={() => onChange(color)}
                className="sr-only"
                aria-label={color ? COLOR_NAMES[color] : "No colour"}
              />
              {color ? (
                <GroupDot color={color} size={18} />
              ) : (
                <Icon name="close" size={14} className="text-ink-faint" />
              )}
            </label>
          );
        })}
      </div>
      <p className="mt-1.5 text-[12px] text-ink-faint">
        Shown as a dot beside the group in mentions, profiles and settings.
      </p>
    </fieldset>
  );
}

/**
 * A group's default channels (K33): people added to the group join them, as
 * in Slack. Offered: open channels, and private ones this admin is in, since
 * only from inside can they add people to one.
 */
function DefaultChannels({ value, onChange }: { value: ID[]; onChange: (ids: ID[]) => void }) {
  const selectId = useId();
  const channels = useWorkspace((s) => s.channels);
  const memberships = useWorkspace((s) => s.memberships);
  const chosen = value
    .map((id) => channels[id])
    .filter((channel): channel is Channel => !!channel)
    .sort((a, b) => a.name.localeCompare(b.name));
  const offered = Object.values(channels)
    .filter(
      (channel) =>
        isRoom(channel.type) &&
        !channel.archived &&
        !value.includes(channel.id) &&
        (channel.type === "public" || channel.id in memberships),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <fieldset>
      <legend className="mb-2 text-[13px] font-medium text-ink-dim">
        Default channels <span className="font-normal text-ink-faint">({value.length})</span>
      </legend>
      {chosen.length > 0 && (
        <ul aria-label="Default channels" className="mb-2 space-y-0.5">
          {chosen.map((channel) => (
            <li
              key={channel.id}
              className="flex items-center gap-2.5 rounded-lg px-2 py-1 text-sm hover:bg-ink/[0.04]"
            >
              <Icon
                name={channel.type === "private" ? "lock" : "hash"}
                size={14}
                className="shrink-0 text-ink-faint"
              />
              <span className="min-w-0 flex-1 truncate">{channel.name}</span>
              <button
                type="button"
                aria-label={`Remove #${channel.name}`}
                onClick={() => onChange(value.filter((id) => id !== channel.id))}
                className="flex size-7 items-center justify-center rounded-md text-ink-faint hover:bg-ink/[0.06] hover:text-ink"
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {offered.length > 0 && (
        <>
          <label htmlFor={selectId} className="sr-only">
            Add a default channel
          </label>
          <select
            id={selectId}
            value=""
            onChange={(event) => {
              if (event.target.value) onChange([...value, event.target.value]);
            }}
            className={inputClass("regular")}
          >
            <option value="">Add a channel…</option>
            {offered.map((channel) => (
              <option key={channel.id} value={channel.id}>
                #{channel.name}
                {channel.type === "private" ? " (private)" : ""}
              </option>
            ))}
          </select>
        </>
      )}
      <p className="mt-1.5 text-[12px] text-ink-faint">
        When you save, everyone in the group joins a channel you add here, and people you add to the
        group later join all of them. Leaving the group does not take anyone out of a channel.
      </p>
    </fieldset>
  );
}

function GroupForm({
  group,
  onDone,
}: {
  group: UserGroup | null;
  onDone: (said: string | null) => void;
}) {
  const client = useClient();
  const confirm = useConfirm();
  const users = useWorkspace((s) => s.users);
  const groups = useWorkspace((s) => s.userGroups);
  const [name, setName] = useState(group?.name ?? "");
  // A new group's handle follows its name until someone types one.
  const [typedHandle, setTypedHandle] = useState<string | null>(group ? group.handle : null);
  const [description, setDescription] = useState(group?.description ?? "");
  const [memberIds, setMemberIds] = useState<ID[]>(group?.memberIds ?? []);
  const [color, setColor] = useState<GroupColor | null>(group?.color ?? null);
  const [channelIds, setChannelIds] = useState<ID[]>(group?.channelIds ?? []);
  const [tried, setTried] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [handleTakenHere, setHandleTakenHere] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const handleField = useRef<HTMLInputElement>(null);
  const handleId = useId();
  const handleHintId = useId();
  const handleErrorId = useId();

  const handle = (typedHandle ?? handleFromName(name)).trim().toLowerCase().replace(/^@/, "");
  const nameProblem = name.trim() ? null : "Give the group a name.";
  const handleIssue =
    handleTakenHere === handle
      ? `@${handle} is taken. Choose another.`
      : handleProblem(handle, users, groups, group?.id ?? null);
  // Said as it is typed once there is something to judge; an empty one only on Save.
  const shownHandleIssue = handle || tried ? handleIssue : null;

  const people = memberIds
    .map((id) => users[id])
    .filter((user): user is User => !!user)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const candidates = useMemo(
    () =>
      Object.values(users).filter(
        (user) => !user.isBot && !user.deactivated && !user.remote && !memberIds.includes(user.id),
      ),
    [users, memberIds],
  );

  const dirty = group
    ? name !== group.name ||
      handle !== group.handle ||
      description !== group.description ||
      memberIds.length !== group.memberIds.length ||
      memberIds.some((id) => !group.memberIds.includes(id)) ||
      color !== (group.color ?? null) ||
      channelIds.length !== (group.channelIds ?? []).length ||
      channelIds.some((id) => !group.channelIds?.includes(id))
    : name.trim() !== "" ||
      description.trim() !== "" ||
      memberIds.length > 0 ||
      color !== null ||
      channelIds.length > 0;

  /** Back to the list, asking first when something typed would be lost, as closing does. */
  async function leave() {
    if (dirty && !busy) {
      const go = await confirm({
        title: group ? "Discard changes to the group?" : "Discard the new group?",
        body: "What you changed here is not saved yet.",
        confirmLabel: "Discard",
      });
      if (!go) return;
    }
    onDone(null);
  }

  async function submit(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    setTried(true);
    if (nameProblem) return nameField.current?.focus();
    if (handleIssue) return handleField.current?.focus();
    setBusy(true);
    setServerError(null);
    const fields = {
      handle,
      name: name.trim(),
      description: description.trim(),
      memberIds,
      color,
      channelIds,
    };
    const answer = group
      ? await client.settings.updateUserGroup(group.id, fields)
      : await client.settings.createUserGroup(fields);
    setBusy(false);
    if (answer instanceof ApiError) {
      if (answer.code === "handle_taken") {
        setHandleTakenHere(handle);
        handleField.current?.focus();
      } else setServerError(failureText("The group was not saved.", answer));
      return;
    }
    onDone(
      group
        ? `Saved @${answer.handle}.`
        : `Made @${answer.handle}. Anyone can mention it in a conversation now.`,
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex min-h-0 flex-col">
      <DialogScroll>
        <div className="space-y-4">
          <UnsavedGuard
            dirty={dirty && !busy}
            what={group ? "changes to the group" : "the new group"}
          />
          <button
            type="button"
            onClick={() => void leave()}
            className="-ml-1 flex items-center gap-1 rounded-md px-1 py-0.5 text-[13px] text-ink-faint hover:text-ink"
          >
            <Icon name="chevronLeft" size={14} />
            All groups
          </button>
          {serverError && (
            <p role="alert" className="rounded-lg bg-alert/10 p-3 text-sm text-alert">
              {serverError}
            </p>
          )}
          <TextField
            ref={nameField}
            label="Name"
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the form's first field, in a view opened to fill it
            autoFocus
            placeholder="Design"
            error={tried && nameProblem ? nameProblem : undefined}
            value={name}
            maxLength={USER_GROUP_NAME_MAX}
            onChange={(event) => setName(event.target.value)}
          />
          <div>
            <label htmlFor={handleId} className="mb-1 block text-[13px] font-medium text-ink-dim">
              Handle
            </label>
            <div className="relative">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-ink-faint"
              >
                @
              </span>
              <input
                ref={handleField}
                id={handleId}
                value={handle}
                maxLength={HANDLE_MAX + 1}
                autoComplete="off"
                spellCheck={false}
                placeholder="design"
                aria-invalid={shownHandleIssue ? true : undefined}
                aria-describedby={
                  shownHandleIssue ? `${handleErrorId} ${handleHintId}` : handleHintId
                }
                onChange={(event) => {
                  setTypedHandle(event.target.value);
                  setHandleTakenHere(null);
                }}
                className={inputClass("regular", "pl-7 font-mono")}
              />
            </div>
            {shownHandleIssue && (
              <p id={handleErrorId} className="mt-1 text-[12px] text-alert">
                {shownHandleIssue}
              </p>
            )}
            <p id={handleHintId} className="mt-1 text-[12px] text-ink-faint">
              What people type after @ to mention the group.
              {typedHandle === null && name.trim()
                ? " Made from the name until you change it."
                : ""}
            </p>
          </div>
          <TextField
            label="Description"
            hint="Optional. Who it is for, shown beside its name."
            value={description}
            maxLength={USER_GROUP_DESCRIPTION_MAX}
            onChange={(event) => setDescription(event.target.value)}
          />
          <ColorChoice value={color} onChange={setColor} />
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-ink-dim">
              People in it <span className="font-normal text-ink-faint">({memberIds.length})</span>
            </legend>
            {people.length === 0 ? (
              <p className="mb-3 text-[13px] text-ink-faint">
                No one yet. A group can be saved empty and filled later.
              </p>
            ) : (
              <ul aria-label="People in the group" className="mb-3 space-y-0.5">
                {people.map((user) => (
                  <li
                    key={user.id}
                    className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-ink/[0.04]"
                  >
                    <Avatar user={user} size={24} />
                    <span className="min-w-0 flex-1 truncate">
                      {user.displayName}{" "}
                      <span className="text-[12px] text-ink-faint">@{user.handle}</span>
                      {user.deactivated && (
                        <span className="ml-2 text-[11px] text-ink-faint">Deactivated</span>
                      )}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${user.displayName}`}
                      onClick={() => setMemberIds((ids) => ids.filter((id) => id !== user.id))}
                      className="flex size-7 items-center justify-center rounded-md text-ink-faint hover:bg-ink/[0.06] hover:text-ink"
                    >
                      <Icon name="close" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <AddPeople
              candidates={candidates}
              where={`@${handle || "the group"}`}
              label="Add people"
              quiet
              onAdd={async (userId) => {
                setMemberIds((ids) => (ids.includes(userId) ? ids : [...ids, userId]));
                return true;
              }}
            />
          </fieldset>
          <DefaultChannels value={channelIds} onChange={setChannelIds} />
        </div>
      </DialogScroll>
      <div className="dialog-foot flex flex-wrap justify-end gap-2">
        <button type="button" className={buttonClass("secondary")} onClick={() => void leave()}>
          Cancel
        </button>
        <button type="submit" className={buttonClass("primary")} aria-disabled={busy || undefined}>
          {busy ? "Saving…" : group ? "Save changes" : "Make group"}
        </button>
      </div>
    </form>
  );
}
