import { endpoints } from "@ownbase/protocol";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import { secretToken } from "../ids.js";
import type { Welcome } from "../welcome/feature.js";
import type { PasswordPolicy } from "./passwordPolicy.js";
import type { MakeMember } from "./register.js";
import type { StartSession } from "./sessions.js";

/** A guest's session lasts a day from joining, however much it is used. */
export const GUEST_SESSION_TTL_MS = 24 * 3600_000;
/** How many guests may be signed in at once; joining past it waits. */
const MAX_GUEST_SESSIONS = 200;

/** Joining as a guest, with a name and no password, and a guest making an account. */
export function registerGuests(
  ctx: ServerContext,
  {
    policy,
    startSession,
    makeMember,
    welcome,
  }: {
    policy: PasswordPolicy;
    startSession: StartSession;
    makeMember: MakeMember;
    welcome: Welcome;
  },
) {
  const { store, settings, gateway, route, requireUser, ration, mutate, network } = ctx;

  route(endpoints.joinAsGuest, async ({ req, body }) => {
    ration("authByAddress", network.callerAddress(req));
    const { token, user } = mutate((emit) => {
      if (settings.get("accessPolicy") !== "guest_allowed")
        throw new HttpError(403, "guest_access_off", "This workspace needs an account to join.");
      // The first person here claims it as owner, which a guest never does.
      if (store.people.count() === 0)
        throw new HttpError(403, "workspace_unclaimed", "This workspace has no owner yet.");
      if (store.accounts.liveGuestSessions() >= MAX_GUEST_SESSIONS)
        throw new HttpError(429, "guests_full", "Too many guests are here now. Try again later.");
      let handle = "";
      do handle = `guest-${secretToken().slice(0, 10).toLowerCase()}`;
      while (store.people.handleTaken(handle));
      // No password can match these: a guest cannot sign in, only resume.
      const user = makeMember(emit, {
        handle,
        displayName: body.displayName,
        passwordHash: "",
        salt: "",
        role: "guest",
      });
      return { token: startSession(req, user.id, GUEST_SESSION_TTL_MS), user };
    });
    return { token, user };
  });

  route(endpoints.createAccountFromGuest, async ({ req, user: me, body }) => {
    if (me.role !== "guest") throw new HttpError(400, "not_a_guest");
    const from = network.callerAddress(req);
    ration("authByAddress", from);
    policy.rationNewHandle(req, body.handle);
    const refuseConversion = () => {
      if (settings.get("accessPolicy") === "invite_only")
        throw new HttpError(403, "invite_required", "This workspace needs an invite to join.");
      if (policy.singleSignOnRequired()) throw policy.ssoRequired("makes new accounts");
      if (store.people.handleTaken(body.handle)) throw new HttpError(409, "handle_taken");
    };
    // Before hashing, so a refusal costs nothing; again after, as it yields.
    refuseConversion();
    const credentials = await policy.newCredentials(body.password, from);
    const { token, user, revoked } = mutate((emit) => {
      // Hashing yields: the guest may have been signed out meanwhile.
      const current = requireUser(req);
      if (current.id !== me.id || current.role !== "guest")
        throw new HttpError(409, "credentials_changed");
      refuseConversion();
      const user = store.accounts.convertGuest(
        me.id,
        body.handle,
        credentials.hash,
        credentials.salt,
      );
      // A guest gets no welcome; the member it becomes does.
      welcome.hold(user);
      const revoked = store.accounts.revokeSessions(me.id);
      const token = startSession(req, me.id);
      emit({ type: "user.updated", user });
      return { token, user, revoked };
    });
    for (const tokenHash of revoked) gateway.disconnectSession(tokenHash);
    policy.authSucceeded(req, body.handle);
    welcome.greet(user.id);
    return { token, user, knownDevice: policy.newKnownDevice(user.id).id };
  });
}
