import type { Access } from "./endpoint.js";
import {
  isRoom,
  type Channel,
  type ID,
  type PermissionHolders,
  type Role,
  type User,
  type WorkspacePermission,
  type WorkspacePermissions,
} from "./entities.js";

/** Owners and admins run the workspace; everything else about a role is a narrower rule. */
export function isAdministrator(role: Role | undefined | null): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Whether an account of `role` may call a route of `access`, as the server
 * decides it; `role` is undefined when nobody is signed in. A bot's routes
 * and an app's take an app's token, never a person's.
 */
export function roleMayCall(access: Access, role: Role | undefined | null): boolean {
  switch (access) {
    case "public":
      return true;
    case "guest":
      return !!role;
    case "member":
      return !!role && role !== "guest";
    case "admin":
      return isAdministrator(role);
    case "owner":
      return role === "owner";
    case "bot":
    case "app":
      return false;
  }
}

/** Visibility must be checked separately; administrators do not gain private-room access. */
export function channelPermissions(user: User | undefined, channel: Channel, isMember: boolean) {
  const room = isRoom(channel.type);
  const active = !!user && !user.deactivated && !user.isBot;
  const administrator = isAdministrator(user?.role);
  const manageManagers =
    active && room && (administrator || (isMember && channel.creatorId === user.id));
  const manage =
    manageManagers || (active && room && isMember && !!channel.managerIds?.includes(user.id));
  return {
    manage,
    manageManagers,
    invite: active && room && !channel.archived && (isMember || administrator),
  };
}

/** Removing a membership is not a ban: public rooms remain readable and joinable. */
export function canRemoveChannelMember(
  actor: User | undefined,
  target: User | undefined,
  channel: Channel,
  actorIsMember: boolean,
): boolean {
  if (!actor || !target || actor.id === target.id || target.role === "owner") return false;
  if (!channelPermissions(actor, channel, actorIsMember).manage) return false;
  if (target.role === "admin" && actor.role !== "owner") return false;
  if (
    (target.id === channel.creatorId || channel.managerIds?.includes(target.id)) &&
    !channelPermissions(actor, channel, actorIsMember).manageManagers
  )
    return false;
  return true;
}

export function canSetChannelManager(
  actor: User | undefined,
  target: User | undefined,
  channel: Channel,
  actorIsMember: boolean,
  manager = true,
): boolean {
  return (
    channelPermissions(actor, channel, actorIsMember).manageManagers &&
    !!target &&
    !target.isBot &&
    (manager
      ? !target.deactivated && target.role === "member"
      : target.role !== "owner" && (target.role !== "admin" || actor?.role === "owner")) &&
    target.id !== channel.creatorId
  );
}

/** The user groups a permission names (K33), or none for `everyone` and `admins`. */
export function holderGroups(holders: PermissionHolders): ID[] {
  return typeof holders === "object" ? holders.groups : [];
}

/**
 * Whether someone of `role`, in the user groups `groupIds`, may do `what`
 * under the workspace's permissions (K23). Owners and admins always may. A
 * permission that names groups (K33) adds the full members in them: a guest
 * is not shown groups, so being in one gives a guest nothing. A guest may use
 * @channel and @here while everyone may, and never creates channels or
 * invites. Inviting also needs the member's own permission: see
 * `mayInvitePeople`.
 */
export function mayUnder(
  permissions: WorkspacePermissions,
  what: WorkspacePermission,
  role: Role | undefined | null,
  groupIds: readonly ID[] = [],
): boolean {
  if (!role) return false;
  if (isAdministrator(role)) return true;
  const holders = permissions[what];
  if (holders === "admins") return false;
  if (holders === "everyone") return what === "notifyChannel" || role !== "guest";
  return role !== "guest" && holders.groups.some((id) => groupIds.includes(id));
}

/** Creating a public or a private channel, as the workspace allows. */
export function mayCreateChannel(
  permissions: WorkspacePermissions,
  type: "public" | "private",
  role: Role | undefined | null,
  groupIds: readonly ID[] = [],
): boolean {
  return mayUnder(
    permissions,
    type === "public" ? "createPublicChannels" : "createPrivateChannels",
    role,
    groupIds,
  );
}

/**
 * Inviting people to the workspace: the account's own permission
 * (`User.canInvite`, always on for an owner or admin), while the workspace
 * lets members, or the groups they are in, invite.
 */
export function mayInvitePeople(
  user: Pick<User, "role" | "canInvite"> | undefined | null,
  permissions: WorkspacePermissions,
  groupIds: readonly ID[] = [],
): boolean {
  return !!user && user.canInvite && mayUnder(permissions, "invitePeople", user.role, groupIds);
}

/**
 * Posting in a channel's own timeline: anyone who may write there, except in
 * an announcement channel, where only those who manage it do (K23), and the
 * full members of the groups it names (K33). Replying in a thread is not
 * this.
 */
export function mayPostInChannel(
  user: User | undefined,
  channel: Channel,
  isMember: boolean,
  groupIds: readonly ID[] = [],
): boolean {
  if (channel.whoCanPost !== "managers") return true;
  if (channelPermissions(user, channel, isMember).manage) return true;
  return (
    !!user &&
    !user.deactivated &&
    !user.isBot &&
    user.role !== "guest" &&
    !!channel.postGroups?.some((id) => groupIds.includes(id))
  );
}

/**
 * Who may do something, said after "Only": the two who always may, then each
 * group's handle. "owners and admins", "owners, admins and @leads",
 * "channel managers, admins, @comms and @leads".
 */
export function holdersInWords(always: readonly [string, string], handles: readonly string[]) {
  const names = [...always, ...handles];
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Adding a workspace emoji: any member, unless the workspace keeps that to
 * its owner and admins. Guests add none.
 */
export function mayAddEmoji(role: Role | undefined | null, adminsOnly: boolean): boolean {
  return !!role && role !== "guest" && (!adminsOnly || isAdministrator(role));
}

/**
 * Making a poll (E6): anyone but a guest, who takes part and votes but does
 * not make one, as with uploads. An app's bot and the server may.
 */
export function mayPostPoll(role: Role | undefined | null): boolean {
  return role !== "guest";
}

/** Sending a GIF from the workspace's GIF search (K21): anyone but a guest. */
export function mayPostGif(role: Role | undefined | null): boolean {
  return role !== "guest";
}

/** Removing a workspace emoji: whoever added it, or an admin. */
export function mayRemoveEmoji(
  user: Pick<User, "id" | "role"> | undefined | null,
  emoji: { createdBy: string },
): boolean {
  return (
    !!user && user.role !== "guest" && (emoji.createdBy === user.id || isAdministrator(user.role))
  );
}

/** Seeing and revoking an invite code: whoever made it, or an admin. */
export function mayManageInvite(
  user: Pick<User, "id" | "role"> | undefined | null,
  invite: { createdBy: string },
): boolean {
  return !!user && (invite.createdBy === user.id || isAdministrator(user.role));
}

/**
 * Why an admin may not change someone's role or account, or null when they
 * may: not their own, never the owner's, another admin's only as the owner.
 */
export function changePersonRefusal(
  actor: Pick<User, "id" | "role">,
  target: Pick<User, "id" | "role">,
): "self" | "owner" | "admin" | null {
  if (target.id === actor.id) return "self";
  if (target.role === "owner") return "owner";
  if (target.role === "admin" && actor.role !== "owner") return "admin";
  return null;
}
