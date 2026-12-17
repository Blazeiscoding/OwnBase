import {
  changePersonRefusal,
  endpoints,
  isAdministrator,
  type ID,
  type ReportedMessage,
  type Timeout,
  type User,
} from "@ownbase/protocol";
import { hashPassword } from "../auth.js";
import { remoteRefused, type ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import { secretToken } from "../ids.js";
import type { registerMessages } from "../messages/feature.js";

function mayChange(me: User, target: User): void {
  const refusal = changePersonRefusal(me, target);
  if (refusal === "self") throw new HttpError(400, "cannot_change_self");
  if (refusal === "owner") throw new HttpError(403, "owner_is_protected");
  if (refusal === "admin")
    throw new HttpError(403, "admins_are_equals", "Only the owner can change another admin.");
}

/** Who deactivated or reactivated someone: an admin, or an extension such as SCIM (P10). */
export type ChangedBy = { person: ID } | { extension: string };

/**
 * Deactivates or reactivates `target` inside the write `afterCommit` belongs
 * to, with an audit entry when that changes anything. Deactivating ends every
 * session and closes every socket: access has to be taken from what is
 * already in their hands. The caller tells everyone, with the person this
 * returns, so a deactivated person drops out of member lists and the
 * composer's suggestions without a reload.
 */
export function setDeactivated(
  { store, gateway }: Pick<ServerContext, "store" | "gateway">,
  afterCommit: (effect: () => void) => void,
  target: User,
  deactivated: boolean,
  by: ChangedBy,
): User {
  const updated = store.people.update(target.id, { deactivated });
  if (deactivated !== target.deactivated)
    store.audit.record({
      actorId: "person" in by ? by.person : null,
      action: deactivated ? "user.deactivated" : "user.reactivated",
      targetType: "user",
      targetId: target.id,
      ...("extension" in by ? { details: { by: by.extension } } : {}),
    });
  if (deactivated) {
    store.accounts.deleteSessionsFor(target.id);
    afterCommit(() => gateway.disconnectUser(target.id));
  }
  return updated;
}

/**
 * An admin looking after the workspace's people: the audit log, everyone's
 * roles and accounts, password and two-step resets, and reported messages.
 */
export function registerMemberAdmin(
  ctx: ServerContext,
  deps: {
    messages: ReturnType<typeof registerMessages>;
  },
) {
  const { store, gateway, route, mutate, requireUser } = ctx;
  const { messages } = deps;

  route(endpoints.listAudit, async ({ query }) => {
    const entries = store.audit.list({ before: query.before, limit: query.limit + 1 });
    const page = entries.slice(0, query.limit);
    return { entries: page, nextCursor: entries.length > query.limit ? page.at(-1)!.id : null };
  });

  route(endpoints.listAllUsers, async () => {
    const lastSeen = store.people.lastSeenByUser();
    const twoStepIds = store.accounts.twoStepUserIds();
    const timeouts = store.people.timeouts();
    return {
      // People from a shared channel's other workspace are that workspace's to manage (K32).
      users: store.people
        .list()
        .filter((u) => !u.remote)
        .map((u) => {
          const timeout = timeouts.get(u.id);
          return {
            ...u,
            lastSeenAt: lastSeen[u.id] ?? null,
            twoStep: twoStepIds.has(u.id),
            ...(timeout ? { timeout } : {}),
          };
        }),
    };
  });

  /**
   * Who an admin may time out (K24): a member or a guest, never an owner, an
   * admin or an app, and never themselves.
   */
  const timeoutTarget = (me: User, targetId: ID): User => {
    const target = store.people.get(targetId);
    if (!target) throw new HttpError(404, "user_not_found");
    if (target.remote) throw remoteRefused();
    if (target.id === me.id) throw new HttpError(400, "cannot_change_self");
    if (target.isBot || isAdministrator(target.role))
      throw new HttpError(403, "timeout_protected", "Owners, admins and apps can't be timed out.");
    return target;
  };

  /** Ends someone's time out early; nothing changes, nor is recorded, for one not timed out. */
  const endTimeout = (me: User, target: User): { timeout: null } => {
    const ended = store.transaction(() => {
      if (!store.people.timeout(target.id)) return false;
      store.people.setTimeout(target.id, null);
      store.audit.record({
        actorId: me.id,
        action: "user.timeout_ended",
        targetType: "user",
        targetId: target.id,
      });
      return true;
    });
    if (ended) gateway.tellPerson(target.id, { type: "timeout", timeout: null });
    return { timeout: null };
  };

  route(endpoints.timeOutUser, async ({ user: me, params, body }) => {
    const target = timeoutTarget(me, params.id);
    if (body.seconds === 0) return endTimeout(me, target);
    const reason = body.reason?.trim();
    const timeout: Timeout = {
      until: Date.now() + body.seconds * 1000,
      ...(reason ? { reason } : {}),
    };
    store.transaction(() => {
      store.people.setTimeout(target.id, timeout);
      store.audit.record({
        actorId: me.id,
        action: "user.timed_out",
        targetType: "user",
        targetId: target.id,
        details: { seconds: body.seconds, until: timeout.until, ...(reason ? { reason } : {}) },
      });
    });
    gateway.tellPerson(target.id, { type: "timeout", timeout });
    return { timeout };
  });

  route(endpoints.updateUserAdmin, async ({ user: me, body, params }) => {
    const target = store.people.get(params.id);
    if (!target) throw new HttpError(404, "user_not_found");
    if (target.remote) throw remoteRefused();
    mayChange(me, target);
    if (body.role !== undefined && target.isBot) {
      throw new HttpError(400, "bots_have_no_role");
    }
    // A guest becomes a member only by choosing a handle and password itself.
    if (target.role === "guest" && (body.role !== undefined || body.canInvite !== undefined)) {
      throw new HttpError(400, "guest_account", "A guest can create an account themselves.");
    }
    if (body.canInvite !== undefined) {
      if (target.isBot) throw new HttpError(400, "bots_cannot_invite");
      // An admin can always invite, so allowing or refusing it would be a
      // setting that does nothing — refused rather than silently stored.
      const resultingRole = body.role ?? target.role;
      if (resultingRole !== "member") {
        throw new HttpError(400, "admins_can_always_invite");
      }
    }

    return mutate((emit, afterCommit) => {
      const hadInvitePermission =
        body.canInvite !== undefined && store.people.invitePermission(target.id);
      let updated = store.people.update(target.id, {
        role: body.role,
        canInvite: body.canInvite,
      });
      // Only what actually changed: setting a role someone already has is not
      // an event anybody needs to account for.
      if (body.role !== undefined && body.role !== target.role) {
        store.audit.record({
          actorId: me.id,
          action: "user.role_changed",
          targetType: "user",
          targetId: target.id,
          details: { from: target.role, to: body.role },
        });
      }
      if (body.canInvite !== undefined && body.canInvite !== hadInvitePermission) {
        store.audit.record({
          actorId: me.id,
          action: body.canInvite
            ? "user.invite_permission_granted"
            : "user.invite_permission_removed",
          targetType: "user",
          targetId: target.id,
        });
      }
      if (body.deactivated !== undefined)
        updated = setDeactivated(ctx, afterCommit, target, body.deactivated, { person: me.id });
      emit({ type: "user.updated", user: updated });
      return { user: updated };
    });
  });

  /**
   * Whose password or two-step sign-in an admin may reset (E11 shares them):
   * someone whose account they may change, but not an app's or a guest's.
   */
  const resettable = (me: User, targetId: ID): { me: User; target: User } => {
    const target = store.people.get(targetId);
    if (!target) throw new HttpError(404, "user_not_found");
    if (target.remote) throw remoteRefused();
    const refusal = changePersonRefusal(me, target);
    if (refusal === "self") throw new HttpError(400, "cannot_reset_self");
    if (target.isBot) throw new HttpError(400, "bots_have_no_password");
    if (target.role === "guest") throw new HttpError(400, "guest_account");
    if (refusal === "owner") throw new HttpError(403, "owner_is_protected");
    if (refusal === "admin") {
      throw new HttpError(
        403,
        "admins_are_equals",
        "Only the owner can reset another admin's password.",
      );
    }
    return { me, target };
  };

  route(endpoints.resetPassword, async ({ req, params }) => {
    // Checked again after hashing, which yields.
    const authorize = () => resettable(requireUser(req), params.id);
    authorize();
    const temporaryPassword = secretToken().slice(0, 16);
    const credentials = await hashPassword(temporaryPassword);
    const { me: actor, target } = authorize();
    const revokedSessions = store.transaction(() => {
      store.accounts.setPassword(target.id, credentials.hash, credentials.salt, true);
      const revoked = store.accounts.revokeSessions(target.id);
      store.audit.record({
        actorId: actor.id,
        action: "user.password_reset",
        targetType: "user",
        targetId: target.id,
        details: { sessionsEnded: revoked.length },
      });
      return revoked;
    });
    for (const tokenHash of revokedSessions) {
      gateway.disconnectSession(tokenHash);
    }
    return { temporaryPassword };
  });

  route(endpoints.resetTwoStep, async ({ user, params }) => {
    const { me: actor, target } = resettable(user, params.id);
    store.transaction(() => {
      if (!store.accounts.disableTwoStep(target.id))
        throw new HttpError(409, "two_step_off", "Their two-step sign-in is already off.");
      store.audit.record({
        actorId: actor.id,
        action: "user.two_step_reset",
        targetType: "user",
        targetId: target.id,
        details: {},
      });
    });
    return { ok: true };
  });

  route(endpoints.listReports, async () => {
    const reports: ReportedMessage[] = [];
    for (const open of store.reports.open()) {
      const channel = store.channels.get(open.channelId);
      if (!channel) continue;
      reports.push({ ...open, message: store.messages.get(open.messageId), channel });
    }
    return { reports };
  });

  route(endpoints.resolveReport, async ({ user: me, body, params, requireConfirmed }) => {
    const { action } = body;
    // Deactivating the author is deactivating someone, which asks as it does
    // from their profile; removing the message or dismissing it does not.
    if (action === "deactivate") requireConfirmed();
    const open = store.reports.open().find((held) => held.messageId === params.id);
    if (!open) throw new HttpError(404, "report_not_found");
    const author = store.people.get(open.authorId);
    if (action === "deactivate" && author) mayChange(me, author);
    mutate((emit, afterCommit) => {
      const message = store.messages.get(open.messageId);
      if (action !== "dismiss" && message) messages.removeMessageWithin(message, emit);
      if (action === "deactivate" && author && !author.deactivated) {
        const updated = setDeactivated(ctx, afterCommit, author, true, { person: me.id });
        emit({ type: "user.updated", user: updated });
      }
      const reports = store.reports.resolve(open.messageId, me.id, action);
      store.audit.record({
        actorId: me.id,
        action: "report.resolved",
        targetType: "user",
        targetId: open.authorId,
        details: { resolution: action, reports },
      });
    });
    return { ok: true };
  });
}
