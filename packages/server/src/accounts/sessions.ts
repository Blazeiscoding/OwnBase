import { endpoints, type ID } from "@ownbase/protocol";
import type { FastifyRequest } from "fastify";
import { hashToken, newSessionToken } from "../auth.js";
import type { ServerContext } from "../core/context.js";
import { bearerToken } from "../core/network.js";
import { HttpError } from "../httpError.js";

/** Signs `userId` in on the device `req` came from; returns the session's token. */
export type StartSession = (req: FastifyRequest, userId: ID, ttlMs?: number) => string;

/** Starts sessions for people who have just shown who they are. */
export function sessionStarter(ctx: ServerContext): StartSession {
  const { store, network, confirmations } = ctx;
  return (req, userId, ttlMs) => {
    const { token, tokenHash } = newSessionToken();
    store.accounts.createSession(tokenHash, userId, network.deviceName(req), ttlMs);
    // Only ever called for someone who has just shown who they are.
    confirmations.confirm(tokenHash);
    return token;
  };
}

/** Signing out, and a signed-in person's own sessions: listed and ended. */
export function registerSessions(ctx: ServerContext) {
  const { store, gateway, route } = ctx;
  ctx.lifecycle.hourly(() =>
    ctx.background.maintain("sessions", () => store.accounts.pruneSessions()),
  );

  route(endpoints.logout, async ({ req }) => {
    const token = bearerToken(req);
    if (token) {
      const tokenHash = hashToken(token);
      store.accounts.deleteSession(tokenHash);
      gateway.disconnectSession(tokenHash);
    }
    return { ok: true };
  });

  route(endpoints.listSessions, async ({ req, user: me }) => {
    const current = hashToken(bearerToken(req)!);
    const currentId = store.accounts.sessionIdFor(current);
    return {
      sessions: store.accounts
        .listSessions(me.id)
        .map((session) => ({ ...session, current: session.id === currentId })),
    };
  });

  route(endpoints.revokeSession, async ({ user: me, params }) => {
    const revoked = store.accounts.revokeSessions(me.id, { id: params.id });
    if (revoked.length === 0) throw new HttpError(404, "session_not_found");
    for (const tokenHash of revoked) gateway.disconnectSession(tokenHash);
    return { ok: true };
  });

  route(endpoints.revokeOtherSessions, async ({ req, user: me }) => {
    const keep = hashToken(bearerToken(req)!);
    const revoked = store.accounts.revokeSessions(me.id, { exceptTokenHash: keep });
    for (const tokenHash of revoked) gateway.disconnectSession(tokenHash);
    return { revoked: revoked.length };
  });
}
