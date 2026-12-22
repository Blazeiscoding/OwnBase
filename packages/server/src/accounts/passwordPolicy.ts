import type { ID, Role, User } from "@ownbase/protocol";
import type { FastifyRequest } from "fastify";
import { hashPassword, hashToken, needsRehash, verifyNoPassword, verifyPassword } from "../auth.js";
import type { ServerContext } from "../core/context.js";
import { bearerToken } from "../core/network.js";
import { HttpError } from "../httpError.js";
import type { LimitKey } from "../limits.js";
import { checkCode, normalRecoveryCode } from "../twoStep.js";
import { knownDevices, type KnownDevice } from "./knownDevices.js";

/** An account as signing in reads it: with its password's hash and salt. */
type Credentialed = User & { passwordHash: string; salt: string };

/** What an account with two-step sign-in gives with its password (E11). */
interface SecondProof {
  code?: string | undefined;
  recoveryCode?: string | undefined;
}

/**
 * The one place a password is accepted, whoever asks: signing in, a
 * signed-in person giving theirs again, changing it, and choosing a new one.
 * Each way applies the same rules here, so none can be missed in one place
 * and kept in another (as #639's was):
 *
 * - Where single sign-on is required, only the owner's password is taken
 *   (P9): `signIn`, `confirm` and the routes that check `mayUsePassword`
 *   before a new one is chosen. `confirmCurrent`, before changing it, still
 *   takes anyone's, so a password they can use when it is turned off again
 *   can be set (#639 chose to keep that).
 * - Every try is rationed before anything says whether it was right, and
 *   what a handle spent is cleared once its owner has shown it is theirs.
 * - A right password whose hash was made at another cost is stored again at
 *   today's (H03).
 * - A password someone chose is hashed only by `newCredentials`.
 */
export function passwordPolicy(ctx: ServerContext) {
  const { opts, store, settings, ration, rationAll, limiter, network } = ctx;
  const extensions = opts.extensions ?? [];
  const devices = knownDevices(settings);

  /** Whether passwords are kept for the owner alone, an extension signing in everyone else (P9). */
  const singleSignOnRequired = () =>
    extensions.some((extension) => extension.requiresSingleSignOn?.() === true);
  /** The owner always may: the way back in when single sign-on fails (P9). */
  const mayUsePassword = (role: Role) => role === "owner" || !singleSignOnRequired();
  const ssoRequired = (what: string) =>
    new HttpError(403, "sso_required", `This workspace ${what} through its single sign-on.`);

  // The network comes first: it has no space in it, so no two pairs share a key.
  const fromNetwork = (req: FastifyRequest, handle: string): LimitKey => [
    "authByHandleAndNetwork",
    `${network.callerNetwork(req)} ${handle.toLowerCase()}`,
  ];
  const fromAnywhere = (handle: string): LimitKey => ["authByHandleAnywhere", handle.toLowerCase()];
  const bySession = (req: FastifyRequest): LimitKey => [
    "authBySession",
    hashToken(bearerToken(req)!),
  ];
  const fromDevice = (device: KnownDevice): LimitKey => ["authByKnownDevice", device.nonce];

  /**
   * Spent by each try at signing in to `handle`, before anything says whether
   * it is right. A known device spends its own limit in place of the handle's
   * (S3), which strangers guessing from many networks may have used up.
   */
  const rationSignIn = (req: FastifyRequest, handle: string, device?: KnownDevice | null): void =>
    rationAll(device ? [fromDevice(device)] : [fromNetwork(req, handle), fromAnywhere(handle)]);
  /**
   * Spent by each try at taking `handle` for a new account. No password of an
   * existing account is tried, so it leaves the limit everyone shares alone:
   * asking for a name must not hold up the person who has it.
   */
  const rationNewHandle = (req: FastifyRequest, handle: string): void =>
    ration(...fromNetwork(req, handle));
  /** Spent by each password someone signed in gives again. */
  const rationSession = (req: FastifyRequest): void => ration(...bySession(req));

  /**
   * Clears what signing in to a handle has spent, here and everywhere. Called
   * once someone has shown the account is theirs, so their own tries, and
   * their own mistakes before the right one, do not add up. A known device
   * spent its own limit only (S3), so only that is cleared: what strangers
   * spent of the handle's stays spent.
   */
  const authSucceeded = (
    req: FastifyRequest,
    handle: string,
    device?: KnownDevice | null,
  ): void => {
    if (device) return limiter?.forget(...fromDevice(device));
    limiter?.forget(...fromNetwork(req, handle));
    limiter?.forget(...fromAnywhere(handle));
  };
  /** The same for a session whose person gave the right password. */
  const sessionConfirmed = (req: FastifyRequest): void => limiter?.forget(...bySession(req));

  /**
   * Stores a password its owner just proved again at today's cost, when its
   * hash was made at another (H03). The hash and salt stored afterwards, or
   * `current` if it was not stored: the old hash still works, and the next
   * sign-in tries again. Never fails a sign-in.
   */
  const upgradeHash = async (
    userId: ID,
    current: { passwordHash: string; salt: string },
    password: string,
    from?: string,
  ): Promise<{ passwordHash: string; salt: string }> => {
    if (!needsRehash(current.passwordHash)) return current;
    try {
      const next = await hashPassword(password, undefined, from);
      if (store.accounts.rehashPassword(userId, current, next))
        return { passwordHash: next.hash, salt: next.salt };
    } catch {
      // Busy with other sign-ins, or the write failed.
    }
    return current;
  };

  /**
   * Whether `proof` passes the second step of `userId`'s two-step sign-in:
   * a code from their authenticator app, else one of their recovery codes.
   * Either is used up when it passes.
   */
  const passSecondStep = (userId: ID, proof: SecondProof): boolean => {
    const second = store.accounts.twoStep(userId);
    if (proof.code !== undefined) {
      const step = checkCode(second.secret!, proof.code, Date.now(), second.step);
      if (step === null) return false;
      store.accounts.useTwoStepStep(userId, step);
      return true;
    }
    if (proof.recoveryCode !== undefined)
      return store.accounts.useRecoveryCode(
        userId,
        hashToken(normalRecoveryCode(proof.recoveryCode)),
      );
    return false;
  };

  /**
   * Signing in with a handle and password: the account it signs in to, as it
   * is now, and the known device it came from. Refuses a wrong password, or a
   * handle nobody has, in the same time; then a deactivated account, then
   * one that must use single sign-on, each said only to whoever knows the
   * password. Two-step sign-in is the caller's next step.
   */
  const signIn = async (
    req: FastifyRequest,
    given: { handle: string; password: string; knownDevice?: string | undefined },
    from: string,
  ): Promise<{ account: Credentialed; device: KnownDevice | null }> => {
    const auth = store.people.authByHandle(given.handle);
    const device = devices.knownDevice(given.knownDevice, auth?.id);
    rationSignIn(req, given.handle, device);
    // A guest has no password: it resumes its session or joins again. Without
    // an account with a password, the same work is done anyway, so the time
    // the refusal takes does not say whether the handle exists.
    const valid =
      auth && auth.role !== "guest"
        ? await verifyPassword(given.password, auth.salt, auth.passwordHash, from)
        : await verifyNoPassword(given.password, from);
    // Before the check below, which then also catches a change made while it hashed.
    const proven = auth && valid ? await upgradeHash(auth.id, auth, given.password, from) : null;
    const latest = auth ? store.people.authByHandle(auth.handle) : null;
    if (
      !auth ||
      !proven ||
      !latest ||
      latest.passwordHash !== proven.passwordHash ||
      latest.salt !== proven.salt
    ) {
      throw new HttpError(401, "invalid_credentials");
    }
    // Said only to someone who knows the password, so it tells a stranger
    // nothing; the person themselves learns why, rather than doubting it.
    if (latest.deactivated)
      throw new HttpError(
        403,
        "account_deactivated",
        "This account is deactivated. Ask an admin of the workspace to reactivate it.",
      );
    // Asked only once the password is right, so it says nothing of who has an
    // account. The owner always may: the way back in (P9).
    if (!mayUsePassword(latest.role)) throw ssoRequired("signs people in");
    return { account: latest, device };
  };

  /**
   * Whether this is the password of the account signed in here, asked before
   * its two-step sign-in or its email address changes, and before an admin
   * changes the workspace, so a stolen session cannot change them. An account
   * with two-step sign-in gives its second step too (S3), so a stolen session
   * with a phished password is not enough either. Guessable by whoever has
   * the session, so rationed for that session. Where single sign-on is
   * required, only the owner's password is taken: anyone else's is an old
   * one, which a stolen session may come with (P9).
   */
  const confirm = async (
    req: FastifyRequest,
    me: User,
    proof: { password: string } & SecondProof,
  ): Promise<void> => {
    if (!mayUsePassword(me.role))
      throw new HttpError(
        403,
        "sso_required",
        "This workspace takes passwords from its owner only. Sign in again with its single sign-on instead.",
      );
    rationSession(req);
    const auth = store.people.authByHandle(me.handle);
    if (!auth) throw new HttpError(404, "user_not_found");
    const valid = await verifyPassword(proof.password, auth.salt, auth.passwordHash);
    if (!valid) throw new HttpError(403, "invalid_credentials", "That is not your password.");
    if (store.accounts.twoStep(auth.id).secret) {
      if (proof.code === undefined && proof.recoveryCode === undefined)
        throw new HttpError(
          403,
          "two_step_required",
          "Enter the code your authenticator app shows, too.",
        );
      if (!passSecondStep(auth.id, proof))
        throw new HttpError(
          403,
          "invalid_two_step_code",
          proof.code !== undefined
            ? "That code is not right. Enter the one your authenticator app shows now."
            : "That recovery code is not right, or has been used.",
        );
    }
    sessionConfirmed(req);
    await upgradeHash(auth.id, auth, proof.password);
  };

  /**
   * The current password of the account signed in here, given to change it:
   * the account as it was when checked. Rationed for the session, as
   * `confirm` is. Taken under single sign-on too (see above).
   */
  const confirmCurrent = async (
    req: FastifyRequest,
    me: User,
    password: string,
  ): Promise<Credentialed> => {
    // The current password is guessable here too, by whoever has the session.
    rationSession(req);
    const auth = store.people.authByHandle(me.handle);
    if (!auth) throw new HttpError(404, "user_not_found");
    const valid = await verifyPassword(password, auth.salt, auth.passwordHash);
    if (!valid)
      throw new HttpError(403, "invalid_credentials", "That is not your current password.");
    sessionConfirmed(req);
    return auth;
  };

  /**
   * The hash and salt to store for a password someone chose: joining,
   * changing theirs, or setting one with a mailed link. Hashing yields, so
   * the caller checks again afterwards that it may still be stored.
   */
  const newCredentials = (password: string, from?: string) =>
    hashPassword(password, undefined, from);

  return {
    singleSignOnRequired,
    mayUsePassword,
    ssoRequired,
    rationSignIn,
    rationNewHandle,
    authSucceeded,
    passSecondStep,
    signIn,
    confirm,
    confirmCurrent,
    newCredentials,
    newKnownDevice: devices.newKnownDevice,
  };
}

export type PasswordPolicy = ReturnType<typeof passwordPolicy>;
