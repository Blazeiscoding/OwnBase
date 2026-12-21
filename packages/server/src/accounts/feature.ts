import {
  endpoints,
  holderGroups,
  holdersInWords,
  isAdministrator,
  mayInvitePeople,
  mayManageInvite,
  PROTOCOL_VERSION,
  type ID,
  type Role,
  type ServerInfo,
  type User,
  type WorkspacePermissions,
} from "@ownbase/protocol";
import type { FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  hashPassword,
  hashToken,
  needsRehash,
  newSessionToken,
  verifyNoPassword,
  verifyPassword,
} from "../auth.js";
import { type Channels } from "../channels/feature.js";
import type { RecordEvent } from "../core/commit.js";
import { type ServerContext } from "../core/context.js";
import type { Welcome } from "../welcome/feature.js";
import { bearerToken } from "../core/network.js";
import { HttpError } from "../httpError.js";
import type { LimitKey } from "../limits.js";
import type { Store } from "../store.js";
import { secretToken } from "../ids.js";
import {
  checkCode,
  newRecoveryCodes,
  newTwoStepSecret,
  normalRecoveryCode,
  otpauthUri,
} from "../twoStep.js";
import { SERVER_BUILD, SERVER_VERSION } from "../version.js";

const TWO_STEP_CHALLENGE_MS = 5 * 60_000;
/** Wrong codes one sign-in may try before its password must be given again (E11). */
const TWO_STEP_TRIES = 5;
const TWO_STEP_SETUP_MS = 10 * 60_000;

/** A guest's session lasts a day from joining, however much it is used. */
export const GUEST_SESSION_TTL_MS = 24 * 3600_000;
/** How many guests may be signed in at once; joining past it waits. */
const MAX_GUEST_SESSIONS = 200;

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

/**
 * The password rules accounts and email share: who may still use a password
 * under single sign-on, and a signed-in person giving theirs again.
 */
export function passwordRules(ctx: ServerContext) {
  const { opts, store, settings, ration, rationAll, limiter, network } = ctx;
  const extensions = opts.extensions ?? [];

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

  /** The workspace's mark on `nonce` for the account `userId`. */
  const deviceMark = (nonce: string, userId: ID): Buffer =>
    createHmac("sha256", settings.get("knownDeviceKey"))
      .update(`known-device\n${userId}\n${nonce}`)
      .digest();
  /**
   * A new id for the device signing in to `userId` now (S3): a random part,
   * and the workspace's mark on it for that account. Nothing is stored; its
   * later sign-ins send it back, and only the mark is checked.
   */
  const newKnownDevice = (userId: ID): KnownDevice => {
    const nonce = secretToken();
    return { id: `${nonce}.${deviceMark(nonce, userId).toString("base64url")}`, nonce };
  };
  /** `id` when it is one this workspace gave a device for `userId`, otherwise null. */
  const knownDevice = (id: string | undefined, userId: ID | undefined): KnownDevice | null => {
    if (!id || !userId) return null;
    const [nonce, mark, ...rest] = id.split(".");
    if (!nonce || !mark || rest.length) return null;
    const expected = deviceMark(nonce, userId);
    const given = Buffer.from(mark, "base64url");
    return given.length === expected.length && timingSafeEqual(given, expected)
      ? { id, nonce }
      : null;
  };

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
   * Whether this is the password of the account signed in here, asked before
   * its two-step sign-in or its email address changes, and before an admin
   * changes the workspace, so a stolen session cannot change them. An account
   * with two-step sign-in gives its second step too (S3), so a stolen session
   * with a phished password is not enough either. Guessable by whoever has
   * the session, so rationed for that session. Where single sign-on is
   * required, only the owner's password is taken: anyone else's is an old
   * one, which a stolen session may come with (P9).
   */
  const confirmPassword = async (
    req: FastifyRequest,
    me: User,
    proof: { password: string; code?: string; recoveryCode?: string },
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
    const second = store.accounts.twoStep(auth.id);
    if (second.secret) {
      if (proof.code === undefined && proof.recoveryCode === undefined)
        throw new HttpError(
          403,
          "two_step_required",
          "Enter the code your authenticator app shows, too.",
        );
      let passed = false;
      if (proof.code !== undefined) {
        const step = checkCode(second.secret, proof.code, Date.now(), second.step);
        if (step !== null) {
          store.accounts.useTwoStepStep(auth.id, step);
          passed = true;
        }
      } else {
        passed = store.accounts.useRecoveryCode(
          auth.id,
          hashToken(normalRecoveryCode(proof.recoveryCode!)),
        );
      }
      if (!passed)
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

  return {
    singleSignOnRequired,
    mayUsePassword,
    ssoRequired,
    rationSignIn,
    rationNewHandle,
    rationSession,
    authSucceeded,
    sessionConfirmed,
    upgradeHash,
    confirmPassword,
    newKnownDevice,
    knownDevice,
  };
}

/** An id a device was given for its sign-ins to one account (S3), and the random part limits key on. */
interface KnownDevice {
  id: string;
  nonce: string;
}

/** Accounts: joining, signing in and out, two-step sign-in, passwords, sessions, guests and invites. */
export function registerAccounts(
  ctx: ServerContext,
  {
    joinPublicChannels,
    iconVersion,
    emailOn,
    welcome,
  }: {
    joinPublicChannels: Channels["joinPublicChannels"];
    iconVersion: () => string | null;
    /** Whether the server sends email (G10). */
    emailOn: () => boolean;
    /** The welcome message new members are sent (K26). */
    welcome: Welcome;
  },
) {
  const { opts, store, settings, gateway, route, requireUser, ration, mutate, network } = ctx;
  const { confirmations } = ctx;
  const extensions = opts.extensions ?? [];
  const {
    singleSignOnRequired,
    mayUsePassword,
    ssoRequired,
    rationSignIn,
    rationNewHandle,
    rationSession,
    authSucceeded,
    sessionConfirmed,
    upgradeHash,
    confirmPassword,
    newKnownDevice,
    knownDevice,
  } = passwordRules(ctx);
  ctx.lifecycle.hourly(() =>
    ctx.background.maintain("sessions", () => store.accounts.pruneSessions()),
  );

  /** Ways to sign in the extensions offer, and who may still use a password (P9). */
  const signInInfo = (): ServerInfo["signIn"] => {
    const methods = extensions.flatMap((extension) => extension.signInMethods?.() ?? []);
    const ownerOnly = singleSignOnRequired();
    return methods.length || ownerOnly
      ? { methods, passwords: ownerOnly ? "owner_only" : "everyone" }
      : undefined;
  };

  /** Makes an account that joins: in every public channel, everyone told, and a welcome held. */
  const makeMember = (
    emit: RecordEvent,
    account: {
      handle: string;
      displayName: string;
      passwordHash: string;
      salt: string;
      role: Exclude<Role, "owner">;
    },
  ): User => {
    const user = store.people.create(account);
    emit({ type: "user.joined", user });
    joinPublicChannels(user.id, emit);
    welcome.hold(user);
    return user;
  };

  /** Signs `userId` in on the device `req` came from; returns the session's token. */
  const startSession = (req: FastifyRequest, userId: ID, ttlMs?: number): string => {
    const { token, tokenHash } = newSessionToken();
    store.accounts.createSession(tokenHash, userId, network.deviceName(req), ttlMs);
    // Only ever called for someone who has just shown who they are.
    confirmations.confirm(tokenHash);
    return token;
  };

  /**
   * The refusals a registration meets before any invite is used, in the order
   * it meets them. Each says no more than its own answer already does.
   */
  const refuseRegistration = (
    req: FastifyRequest,
    body: { handle: string; claimCode?: string },
    isFirstUser: boolean,
  ): void => {
    if (store.people.handleTaken(body.handle)) {
      throw new HttpError(409, "handle_taken");
    }

    if (isFirstUser) {
      const expected = settings.get("claimCode");
      if (expected && !network.isLocalRequest(req) && body.claimCode !== expected) {
        throw new HttpError(
          403,
          "claim_required",
          "This workspace has no owner yet. Enter the claim code its host showed when it started.",
        );
      }
    }

    if (!isFirstUser && singleSignOnRequired()) throw ssoRequired("makes new accounts");
  };
  const inviteRequired = () =>
    new HttpError(403, "invite_required", "This workspace needs a valid invite code to join.");

  route(endpoints.register, async ({ req, body }) => {
    const from = network.callerAddress(req);
    ration("authByAddress", from);
    rationNewHandle(req, body.handle);
    // Refused before hashing, which is the costly part, so a registration
    // that cannot succeed costs this machine nothing. Checked again below,
    // since any of it may change while the password hashes.
    {
      const isFirstUser = store.people.count() === 0;
      refuseRegistration(req, body, isFirstUser);
      if (
        !isFirstUser &&
        settings.get("accessPolicy") === "invite_only" &&
        !(body.inviteCode && store.accounts.getInvite(body.inviteCode)?.status === "active")
      )
        throw inviteRequired();
    }
    const credentials = await hashPassword(body.password, undefined, from);
    // Everything after hashing is synchronous: concurrent registrations cannot
    // both become owner or consume the same final invitation use.
    const { token, user } = mutate((emit) => {
      const isFirstUser = store.people.count() === 0;
      refuseRegistration(req, body, isFirstUser);

      // A mailed invite is used up wherever it is used: it carries an address.
      const mailedTo =
        !isFirstUser && body.inviteCode ? store.accounts.invitedAddress(body.inviteCode) : null;
      let invitedAddress: string | null = null;
      if (!isFirstUser && (settings.get("accessPolicy") === "invite_only" || mailedTo)) {
        const used = !!body.inviteCode && store.accounts.consumeInvite(body.inviteCode);
        if (used) invitedAddress = mailedTo;
        else if (settings.get("accessPolicy") === "invite_only") throw inviteRequired();
      }
      const account = {
        handle: body.handle,
        displayName: body.displayName,
        passwordHash: credentials.hash,
        salt: credentials.salt,
      };
      const user = isFirstUser
        ? store.people.create({ ...account, role: "owner" })
        : makeMember(emit, { ...account, role: "member" });
      // Unless another account here already has it: one address, one account.
      if (invitedAddress && !store.email.ownerOf(invitedAddress))
        store.email.confirm(user.id, invitedAddress);

      if (isFirstUser) {
        // Single use: the workspace now has an owner and cannot be claimed again.
        settings.set("claimCode", null);
        const general = store.channels.create({
          type: "public",
          name: "general",
          description: "This channel is for workspace-wide communication.",
          creatorId: user.id,
          memberIds: [user.id],
        });
        emit({ type: "channel.created", channel: general });
      }
      return { token: startSession(req, user.id), user };
    });
    // A handle that is now yours was not a guess at someone else's, and a new
    // account mistyping its own password twice should not then be locked out.
    authSucceeded(req, body.handle);
    welcome.greet(user.id);
    return { token, user, knownDevice: newKnownDevice(user.id).id };
  });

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
    rationNewHandle(req, body.handle);
    const refuseConversion = () => {
      if (settings.get("accessPolicy") === "invite_only")
        throw new HttpError(403, "invite_required", "This workspace needs an invite to join.");
      if (singleSignOnRequired()) throw ssoRequired("makes new accounts");
      if (store.people.handleTaken(body.handle)) throw new HttpError(409, "handle_taken");
    };
    // Before hashing, so a refusal costs nothing; again after, as it yields.
    refuseConversion();
    const credentials = await hashPassword(body.password, undefined, from);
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
    authSucceeded(req, body.handle);
    welcome.greet(user.id);
    return { token, user, knownDevice: newKnownDevice(user.id).id };
  });

  route(endpoints.login, async ({ req, body }) => {
    // Keyed on the handle as well as the address: an account is worth
    // protecting from many machines, and an address from many accounts.
    const from = network.callerAddress(req);
    ration("authByAddress", from);
    const auth = store.people.authByHandle(body.handle);
    const device = knownDevice(body.knownDevice, auth?.id);
    rationSignIn(req, body.handle, device);
    // A guest has no password: it resumes its session or joins again. Without
    // an account with a password, the same work is done anyway, so the time
    // the refusal takes does not say whether the handle exists.
    const valid =
      auth && auth.role !== "guest"
        ? await verifyPassword(body.password, auth.salt, auth.passwordHash, from)
        : await verifyNoPassword(body.password, from);
    // Before the check below, which then also catches a change made while it hashed.
    const proven = auth && valid ? await upgradeHash(auth.id, auth, body.password, from) : null;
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
    // An account with two-step sign-in has a second step to pass first (E11).
    // What its handle has spent stays spent until then, so a right password
    // does not buy more guesses at the code.
    if (store.accounts.twoStep(auth.id).secret) {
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
        userId: auth.id,
        passwordHash: latest.passwordHash,
        expiresAt: now + TWO_STEP_CHALLENGE_MS,
        tries: 0,
        device,
      });
      return { twoStep: { challenge, expiresAt: now + TWO_STEP_CHALLENGE_MS } };
    }
    authSucceeded(req, auth.handle, device);
    const token = startSession(req, auth.id);
    welcome.greet(auth.id);
    const { passwordHash: _p, salt: _s, ...user } = latest;
    return {
      token,
      user,
      mustChangePassword: store.accounts.mustChangePassword(auth.id),
      knownDevice: (device ?? newKnownDevice(auth.id)).id,
    };
  });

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
    rationSignIn(req, auth.handle, held.device);
    const second = store.accounts.twoStep(auth.id);
    let passed = second.secret === null; // Reset meanwhile: the password is enough again.
    if (!passed && body.code !== undefined) {
      const step = checkCode(second.secret!, body.code, Date.now(), second.step);
      if (step !== null) {
        store.accounts.useTwoStepStep(auth.id, step);
        passed = true;
      }
    } else if (!passed && body.recoveryCode !== undefined) {
      passed = store.accounts.useRecoveryCode(
        auth.id,
        hashToken(normalRecoveryCode(body.recoveryCode)),
      );
    }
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
    if (!mayUsePassword(auth.role)) throw ssoRequired("signs people in");
    authSucceeded(req, auth.handle, held.device);
    const token = startSession(req, auth.id);
    welcome.greet(auth.id);
    const { passwordHash: _p, salt: _s, ...user } = auth;
    return {
      token,
      user,
      mustChangePassword: store.accounts.mustChangePassword(auth.id),
      recoveryCodesLeft: store.accounts.twoStep(auth.id).codesLeft,
      knownDevice: (held.device ?? newKnownDevice(auth.id)).id,
    };
  });

  route(endpoints.logout, async ({ req }) => {
    const token = bearerToken(req);
    if (token) {
      const tokenHash = hashToken(token);
      store.accounts.deleteSession(tokenHash);
      gateway.disconnectSession(tokenHash);
    }
    return { ok: true };
  });

  route(endpoints.changePassword, async ({ req, user: me, body }) => {
    // The current password is guessable here too, by whoever has the session.
    rationSession(req);
    const auth = store.people.authByHandle(me.handle);
    if (!auth) throw new HttpError(404, "user_not_found");
    const valid = await verifyPassword(body.currentPassword, auth.salt, auth.passwordHash);
    if (!valid)
      throw new HttpError(403, "invalid_credentials", "That is not your current password.");
    sessionConfirmed(req);
    const credentials = await hashPassword(body.newPassword);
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
    await confirmPassword(req, me, body);
    confirmations.confirm(hashToken(bearerToken(req)!));
    return { ok: true };
  });

  /** Keys being set up, waiting for their first code (E11), by account. In memory. */
  const twoStepSetups = new Map<ID, { secret: string; expiresAt: number }>();

  route(endpoints.twoStep, async ({ user: me }) => {
    const second = store.accounts.twoStep(me.id);
    return { enabled: second.secret !== null, recoveryCodesLeft: second.codesLeft };
  });

  route(endpoints.startTwoStep, async ({ req, user: me, body }) => {
    // First: once it is on, the password alone is not enough to say so (S3).
    if (store.accounts.twoStep(me.id).secret)
      throw new HttpError(409, "two_step_on", "Two-step sign-in is already on.");
    await confirmPassword(req, me, body);
    const secret = newTwoStepSecret();
    twoStepSetups.set(me.id, { secret, expiresAt: Date.now() + TWO_STEP_SETUP_MS });
    return { secret, uri: otpauthUri(secret, settings.get("workspaceName"), me.handle) };
  });

  route(endpoints.enableTwoStep, async ({ user: me, body }) => {
    const setup = twoStepSetups.get(me.id);
    if (!setup || setup.expiresAt <= Date.now()) {
      twoStepSetups.delete(me.id);
      throw new HttpError(409, "two_step_setup_expired", "Setting up took too long. Start again.");
    }
    const step = checkCode(setup.secret, body.code, Date.now(), null);
    if (step === null)
      throw new HttpError(
        400,
        "invalid_two_step_code",
        "That code is not right. Enter the one your authenticator app shows now.",
      );
    const recoveryCodes = newRecoveryCodes();
    store.transaction(() =>
      store.accounts.enableTwoStep(
        me.id,
        setup.secret,
        step,
        recoveryCodes.map((code) => hashToken(normalRecoveryCode(code))),
      ),
    );
    twoStepSetups.delete(me.id);
    return { recoveryCodes };
  });

  route(endpoints.newRecoveryCodes, async ({ req, user: me, body }) => {
    await confirmPassword(req, me, body);
    if (!store.accounts.twoStep(me.id).secret)
      throw new HttpError(409, "two_step_off", "Two-step sign-in is off.");
    const recoveryCodes = newRecoveryCodes();
    store.transaction(() =>
      store.accounts.replaceRecoveryCodes(
        me.id,
        recoveryCodes.map((code) => hashToken(normalRecoveryCode(code))),
      ),
    );
    return { recoveryCodes };
  });

  route(endpoints.disableTwoStep, async ({ req, user: me, body }) => {
    await confirmPassword(req, me, body);
    store.transaction(() => store.accounts.disableTwoStep(me.id));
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

  route(endpoints.serverInfo, async ({ req }) => {
    const userCount = store.people.count();
    const signIn = signInInfo();
    return {
      app: "ownbase",
      protocolVersion: PROTOCOL_VERSION,
      serverVersion: SERVER_VERSION,
      ...(SERVER_BUILD ? { build: SERVER_BUILD } : {}),
      workspaceName: settings.get("workspaceName"),
      userCount,
      requiresInvite: userCount > 0 && settings.get("accessPolicy") === "invite_only",
      accessPolicy: settings.get("accessPolicy"),
      requiresClaim: userCount === 0 && !!settings.get("claimCode") && !network.isLocalRequest(req),
      workspaceCopies: opts.dataDir !== ":memory:",
      ...(network.publicUrl() ? { publicUrl: network.publicUrl() } : {}),
      iconVersion: iconVersion(),
      ...(signIn ? { signIn } : {}),
      email: emailOn(),
    };
  });

  return { makeMember, startSession };
}

export type Accounts = ReturnType<typeof registerAccounts>;
