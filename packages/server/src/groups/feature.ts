import {
  endpoints,
  holderGroups,
  isRoom,
  WORKSPACE_PERMISSIONS,
  type AuditEntry,
  type ID,
  type User,
  type UserGroup,
  type WorkspacePermissions,
} from "@ownbase/protocol";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";

/**
 * User groups (J13): admins make them, rename them, change who is in them and
 * delete them, each change written to the audit log and told to everyone but
 * guests. Any full member may mention one; `MessageStore` turns a mention
 * into a mention of each person in it who is in the conversation. A group can
 * hold workspace permissions and posting in announcement channels, has a
 * colour, and has default channels its new people join (K33).
 */
export function registerGroups(ctx: ServerContext) {
  const { store, gateway, route, mutate, settings } = ctx;

  const handleRefused = (handle: string) =>
    new HttpError(409, "handle_taken", `@${handle} is taken. Choose another handle.`);

  /** The people a group may hold: accounts that exist, and not apps. */
  const checkedMembers = (ids: readonly ID[]): ID[] => {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      const user = store.people.get(id);
      if (!user || user.isBot || user.remote)
        throw new HttpError(
          400,
          "invalid_group_member",
          "Only people of this workspace can be in a group.",
        );
    }
    return unique;
  };

  /**
   * Default channels an admin may choose (K33): open channels, and private
   * ones only when they are in it, since they could not add anyone to a
   * private channel they are not in.
   */
  const checkedChannels = (ids: readonly ID[], me: User): ID[] => {
    const unique = [...new Set(ids)];
    for (const id of unique) {
      const channel = store.channels.get(id);
      if (!channel || !isRoom(channel.type) || !store.canAccess(id, me.id))
        throw new HttpError(400, "invalid_group_channel", "That channel is gone. Choose another.");
      if (channel.archived)
        throw new HttpError(
          400,
          "invalid_group_channel",
          `#${channel.name} is archived. Choose another channel.`,
        );
      if (channel.type === "private" && !store.channels.isMember(id, me.id))
        throw new HttpError(
          400,
          "invalid_group_channel",
          `You're not in #${channel.name}, so you can't add people to it. Choose another channel.`,
        );
    }
    return unique;
  };

  /**
   * Puts people in a group's default channels, as Slack does when someone is
   * added to a group. A private channel takes them only while the admin who
   * added them is in it, and never takes a guest. Nobody deactivated joins.
   */
  const joinDefaults = (
    pairs: Iterable<[userId: ID, channelId: ID]>,
    me: User,
    emit: Parameters<Parameters<typeof mutate>[0]>[0],
  ) => {
    for (const [userId, channelId] of pairs) {
      const channel = store.channels.get(channelId);
      const user = store.people.get(userId);
      if (!channel || channel.archived || !isRoom(channel.type)) continue;
      if (!user || user.deactivated || user.isBot || user.remote) continue;
      if (
        channel.type === "private" &&
        (user.role === "guest" || !store.channels.isMember(channelId, me.id))
      )
        continue;
      if (store.channels.inviteMember(channelId, userId))
        emit({ type: "member.joined", channelId, userId });
    }
  };

  route(endpoints.createUserGroup, async ({ user: me, body }) => {
    const memberIds = checkedMembers(body.memberIds);
    const channelIds = checkedChannels(body.channelIds, me);
    const group = mutate((emit) => {
      if (store.people.handleTaken(body.handle)) throw handleRefused(body.handle);
      const made = store.groups.create({ ...body, memberIds, channelIds }, me.id);
      store.audit.record({
        actorId: me.id,
        action: "group.created",
        targetType: "group",
        targetId: made.id,
        details: {
          handle: made.handle,
          name: made.name,
          members: made.memberIds.length,
          ...(channelIds.length > 0 ? { channels: channelIds.length } : {}),
        },
      });
      joinDefaults(pairs(memberIds, channelIds), me, emit);
      return made;
    });
    gateway.tellMembers({ type: "userGroup.saved", group });
    return { group };
  });

  route(endpoints.updateUserGroup, async ({ user: me, params, body }) => {
    const memberIds = body.memberIds ? checkedMembers(body.memberIds) : undefined;
    const before = store.groups.get(params.id);
    if (!before) throw new HttpError(404, "group_not_found", "That group is gone.");
    // Channels already chosen stay valid for whoever saves next, even one
    // who is not in a private one of them; only those added are checked.
    const channelIds = body.channelIds
      ? [
          ...(before.channelIds?.filter((id) => body.channelIds!.includes(id)) ?? []),
          ...checkedChannels(
            body.channelIds.filter((id) => !before.channelIds?.includes(id)),
            me,
          ),
        ]
      : undefined;
    const group = mutate((emit) => {
      if (body.handle !== undefined && body.handle !== before.handle) {
        if (store.people.handleTaken(body.handle)) throw handleRefused(body.handle);
      }
      const after = store.groups.update(before.id, { ...body, memberIds, channelIds });
      store.audit.record({
        actorId: me.id,
        action: "group.updated",
        targetType: "group",
        targetId: after.id,
        details: changes(before, after),
      });
      // New people join every default channel, and everyone in it joins a
      // channel newly made a default one. Someone who left a default
      // channel is not put back by an unrelated change.
      const oldMembers = new Set(before.memberIds);
      const oldChannels = new Set(before.channelIds ?? []);
      const joins = new Map<string, [ID, ID]>();
      for (const [userId, channelId] of pairs(after.memberIds, after.channelIds ?? []))
        if (!oldMembers.has(userId) || !oldChannels.has(channelId))
          joins.set(`${userId} ${channelId}`, [userId, channelId]);
      joinDefaults(joins.values(), me, emit);
      return after;
    });
    gateway.tellMembers({ type: "userGroup.saved", group });
    return { group };
  });

  route(endpoints.deleteUserGroup, async ({ user: me, params }) => {
    let permissions: WorkspacePermissions | null = null;
    const deleted = mutate((emit) => {
      const group = store.groups.get(params.id);
      if (!group) return false;
      // What the group held goes with it, in the same change (K33).
      const before = settings.get("workspacePermissions");
      const held = WORKSPACE_PERMISSIONS.filter((name) =>
        holderGroups(before[name]).includes(group.id),
      );
      if (held.length > 0) {
        const after = { ...before };
        for (const name of held) {
          const left = holderGroups(before[name]).filter((id) => id !== group.id);
          after[name] = left.length > 0 ? { groups: left } : "admins";
        }
        settings.set("workspacePermissions", after);
        permissions = after;
      }
      const channels = store.channels.dropPostGroup(group.id);
      store.groups.delete(group.id);
      store.audit.record({
        actorId: me.id,
        action: "group.deleted",
        targetType: "group",
        targetId: group.id,
        details: {
          handle: group.handle,
          members: group.memberIds.length,
          ...(held.length > 0 ? { permissions: held.join(", ") } : {}),
          ...(channels.length > 0 ? { postingIn: channels.length } : {}),
        },
      });
      for (const id of channels)
        emit({ type: "channel.updated", channel: store.channels.get(id)! });
      return true;
    });
    if (deleted) gateway.tellMembers({ type: "userGroup.deleted", id: params.id });
    if (permissions) gateway.tellEveryone({ type: "workspace.permissions", permissions });
    return { ok: true };
  });

  return {
    /** Guests see no groups: a group can hold people a guest cannot see. */
    snapshot: (user: User) => ({
      userGroups: user.role === "guest" ? [] : store.groups.list(),
    }),
  };
}

/** Every person paired with every channel. */
function* pairs(userIds: readonly ID[], channelIds: readonly ID[]): Generator<[ID, ID]> {
  for (const channelId of channelIds) for (const userId of userIds) yield [userId, channelId];
}

/** What an update changed, for the audit log: the words, and how many came and went. */
function changes(before: UserGroup, after: UserGroup): AuditEntry["details"] {
  const details: AuditEntry["details"] = { handle: after.handle };
  if (before.handle !== after.handle) details.previousHandle = before.handle;
  if (before.name !== after.name) details.name = after.name;
  if (before.description !== after.description) details.description = after.description;
  if ((before.color ?? null) !== (after.color ?? null)) details.color = after.color ?? null;
  const added = after.memberIds.filter((id) => !before.memberIds.includes(id)).length;
  const removed = before.memberIds.filter((id) => !after.memberIds.includes(id)).length;
  if (added > 0) details.added = added;
  if (removed > 0) details.removed = removed;
  const channelsBefore = before.channelIds ?? [];
  const channelsAfter = after.channelIds ?? [];
  if (
    channelsBefore.length !== channelsAfter.length ||
    channelsAfter.some((id) => !channelsBefore.includes(id))
  )
    details.channels = channelsAfter.length;
  return details;
}
