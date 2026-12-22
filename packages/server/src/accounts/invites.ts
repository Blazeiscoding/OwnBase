import {
  endpoints,
  holderGroups,
  holdersInWords,
  isAdministrator,
  mayInvitePeople,
  mayManageInvite,
  type User,
  type WorkspacePermissions,
} from "@ownbase/protocol";
import { hashToken } from "../auth.js";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import type { Store } from "../store.js";

/** Identifies an invite in the audit log without writing down the code itself. */
export const inviteFingerprint = (code: string) => hashToken(code).slice(0, 12);

/**
 * Refuses an invite from someone who may not make one: a member the owner
 * and admins have not allowed (`made` says what they were making), or any
 * member while the workspace keeps inviting to its owner and admins (K23).
 */
export function requireInvitePermission(
  store: Store,
  me: User,
  permissions: WorkspacePermissions,
  made: string,
): void {
  if (mayInvitePeople(me, permissions, store.groups.idsOf(me.id))) return;
  const holders = holdersInWords(
    ["owners", "admins"],
    store.groups.handlesOf(holderGroups(permissions.invitePeople)),
  );
  throw new HttpError(
    403,
    "invite_permission_required",
    me.canInvite
      ? `Only ${holders} can invite people to this workspace.`
      : `Only people an administrator has allowed can ${made}.`,
  );
}

/** Invite codes: made, listed and revoked. */
export function registerInvites(ctx: ServerContext) {
  const { store, settings, route } = ctx;

  route(endpoints.createInvite, async ({ user: me, body }) => {
    // A code is a way into the workspace, so making one is something a member
    // is given. Owners and admins always may; see `canInvite` on the user.
    requireInvitePermission(store, me, settings.get("workspacePermissions"), "create invite codes");
    const invite = store.transaction(() => {
      const created = store.accounts.createInvite({
        createdBy: me.id,
        expiresAt: body.expiresInHours ? Date.now() + body.expiresInHours * 3600_000 : null,
        maxUses: body.maxUses ?? null,
      });
      store.audit.record({
        actorId: me.id,
        action: "invite.created",
        targetType: "invite",
        targetId: inviteFingerprint(created.code),
        details: { expiresAt: created.expiresAt, maxUses: created.maxUses },
      });
      return created;
    });
    return { invite };
  });

  route(endpoints.listInvites, async ({ user: me }) => {
    const admin = isAdministrator(me.role);
    return { invites: store.accounts.listInvites(admin ? {} : { createdBy: me.id }) };
  });

  route(endpoints.revokeInvite, async ({ req, user: me, params }) => {
    const invite = store.accounts.getInvite(params.code);
    if (!invite || !mayManageInvite(me, invite)) {
      throw new HttpError(404, "invite_not_found");
    }
    const revoked = store.transaction(() => {
      if (!store.accounts.revokeInvite(invite.code, me.id)) return false;
      store.audit.record({
        actorId: me.id,
        action: "invite.revoked",
        targetType: "invite",
        targetId: inviteFingerprint(invite.code),
        details: { createdBy: invite.createdBy },
      });
      return true;
    });
    if (revoked) {
      // Without the code: the log is not somewhere a credential should end up.
      req.log.info({ createdBy: invite.createdBy, by: me.id }, "invite revoked");
    }
    return { invite: store.accounts.getInvite(invite.code)! };
  });
}
