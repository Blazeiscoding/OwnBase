import { endpoints, type ID } from "@ownbase/protocol";
import { hashToken } from "../auth.js";
import type { ServerContext } from "../core/context.js";
import { bearerToken } from "../core/network.js";
import { HttpError } from "../httpError.js";
import { secretToken } from "../ids.js";
import type { Welcome } from "../welcome/feature.js";
import type { KnownDevice } from "./knownDevices.js";
import type { PasswordPolicy } from "./passwordPolicy.js";
import type { StartSession } from "./sessions.js";

const TWO_STEP_CHALLENGE_MS = 5 * 60_000;
/** Wrong codes one sign-in may try before its password must be given again (E11). */
const TWO_STEP_TRIES = 5;

/**
 * Signing in with a password, and its second step for an account with
 * two-step sign-in; changing a password, and giving it again to confirm it
 * is you. Every password goes through `policy`.
 */
export function registerSignIn(
  ctx: ServerContext,
  {
    policy,
    startSession,
    welcome,
  }: { policy: PasswordPolicy; startSession: StartSession; welcome: Welcome },
) {
  const { store, gateway, route, requireUser, ration, network, confirmations } = ctx;

  /**
   * Sign-ins waiting on their second step (E11), by their challenge's hash:
   * whose, with the password they gave, until when, how many wrong codes so
   * far, and the known device they came from (S3). In memory: a restart asks
   * for the password again.
   */
  const twoStepChallenges = new Map<
    string,
    {
      userId: ID;
      passwordHash: string;
      expiresAt: number;
      tries: number;
      device: KnownDevice | null;
    }
  >();

  route(endpoints.login, async ({ req, body }) => {
    // Keyed on the handle as well as the address: an account is worth
    // protecting from many machines, and an address from many accounts.
    const from = network.callerAddress(req);
    ration("authByAddress", from);
    const { account, device } = await policy.signIn(req, body, from);
    // An account with two-step sign-in has a second step to pass first (E11).
    // What its handle has spent stays spent until then, so a right password
    // does not buy more guesses at the code.
    if (store.accounts.twoStep(account.id).secret) {
      if (!body.twoStep)
        throw new HttpError(
          401,
          "two_step_required",
          "This account asks for a code from an authenticator app. Update OwnBase to sign in with it.",
        );
      const challenge = secretToken();
      const now = Date.now();
      for (const [key, held] of twoStepChallenges)
        if (held.expiresAt <= now) twoStepChallenges.delete(key);
      twoStepChallenges.set(hashToken(challenge), {
        userId: account.id,
        passwordHash: account.passwordHash,
        expiresAt: now + TWO_STEP_CHALLENGE_MS,
        tries: 0,
        device,
      });
      return { twoStep: { challenge, expiresAt: now + TWO_STEP_CHALLENGE_MS } };
    }
    policy.authSucceeded(req, account.handle, device);
    const token = startSession(req, account.id);
    welcome.greet(account.id);
    const { passwordHash: _p, salt: _s, ...user } = account;
    return {
      token,
      user,
      mustChangePassword: store.accounts.mustChangePassword(account.id),
      knownDevice: (device ?? policy.newKnownDevice(account.id)).id,
    };
  });

  route(endpoints.signInSecondStep, async ({ req, body }) => {
    ration("authByAddress", network.callerAddress(req));
    const key = hashToken(body.challenge);
    const held = twoStepChallenges.get(key);
    const expired = () =>
      new HttpError(
        401,
        "two_step_expired",
        "That sign-in has expired. Enter your password again.",
      );
    if (!held || held.expiresAt <= Date.now()) {
      twoStepChallenges.delete(key);
      throw expired();
    }
    const account = store.people.get(held.userId);
    const auth = account ? store.people.authByHandle(account.handle) : null;
    if (!auth || auth.deactivated || auth.passwordHash !== held.passwordHash) {
      twoStepChallenges.delete(key);
      throw expired();
    }
    policy.rationSignIn(req, auth.handle, held.device);
    // Reset meanwhile: the password is enough again.
    const passed =
      store.accounts.twoStep(auth.id).secret === null || policy.passSecondStep(auth.id, body);
    if (!passed) {
      held.tries++;
      if (held.tries >= TWO_STEP_TRIES) {
        twoStepChallenges.delete(key);
        throw new HttpError(
          401,
          "two_step_expired",
          "That was too many wrong codes. Enter your password again.",
        );
      }
      throw new HttpError(
        401,
        "invalid_two_step_code",
        body.code !== undefined
          ? "That code is not right. Enter the one your authenticator app shows now."
          : "That recovery code is not right, or has been used.",
      );
    }
    twoStepChallenges.delete(key);
    // Required since the first step (P9).
    if (!policy.mayUsePassword(auth.role)) throw policy.ssoRequired("signs people in");
    policy.authSucceeded(req, auth.handle, held.device);
    const token = startSession(req, auth.id);
    welcome.greet(auth.id);
    const { passwordHash: _p, salt: _s, ...user } = auth;
    return {
      token,
      user,
      mustChangePassword: store.accounts.mustChangePassword(auth.id),
      recoveryCodesLeft: store.accounts.twoStep(auth.id).codesLeft,
      knownDevice: (held.device ?? policy.newKnownDevice(auth.id)).id,
    };
  });

  route(endpoints.changePassword, async ({ req, user: me, body }) => {
    const auth = await policy.confirmCurrent(req, me, body.currentPassword);
    const credentials = await policy.newCredentials(body.newPassword);
    // Hashing yields: sign-out, deactivation, or another reset may have happened meanwhile.
    requireUser(req);
    const latest = store.people.authByHandle(me.handle);
    if (!latest || latest.passwordHash !== auth.passwordHash || latest.salt !== auth.salt) {
      throw new HttpError(
        409,
        "credentials_changed",
        "Your password changed while this request was running. Sign in again.",
      );
    }
    const keep = hashToken(bearerToken(req)!);
    const revokedSessions = store.transaction(() => {
      store.accounts.setPassword(me.id, credentials.hash, credentials.salt);
      return store.accounts.revokeSessions(me.id, { exceptTokenHash: keep });
    });
    for (const revoked of revokedSessions) {
      gateway.disconnectSession(revoked);
    }
    // What this session showed was the old one.
    confirmations.drop(keep);
    return { ok: true };
  });

  route(endpoints.confirmPassword, async ({ req, user: me, body }) => {
    await policy.confirm(req, me, body);
    confirmations.confirm(hashToken(bearerToken(req)!));
    return { ok: true };
  });
}
