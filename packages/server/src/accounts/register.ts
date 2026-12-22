import { endpoints, type Role, type User } from "@ownbase/protocol";
import type { FastifyRequest } from "fastify";
import type { Channels } from "../channels/feature.js";
import type { RecordEvent } from "../core/commit.js";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import type { Welcome } from "../welcome/feature.js";
import type { PasswordPolicy } from "./passwordPolicy.js";
import type { StartSession } from "./sessions.js";

/** Makes an account that joins: in every public channel, everyone told, and a welcome held. */
export type MakeMember = (
  emit: RecordEvent,
  account: {
    handle: string;
    displayName: string;
    passwordHash: string;
    salt: string;
    role: Exclude<Role, "owner">;
  },
) => User;

export function memberMaker(
  ctx: ServerContext,
  {
    joinPublicChannels,
    welcome,
  }: { joinPublicChannels: Channels["joinPublicChannels"]; welcome: Welcome },
): MakeMember {
  const { store } = ctx;
  return (emit, account) => {
    const user = store.people.create(account);
    emit({ type: "user.joined", user });
    joinPublicChannels(user.id, emit);
    welcome.hold(user);
    return user;
  };
}

/** Joining with a new account: the first one claims the workspace as its owner. */
export function registerJoining(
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
  const { store, settings, route, ration, mutate, network } = ctx;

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

    if (!isFirstUser && policy.singleSignOnRequired())
      throw policy.ssoRequired("makes new accounts");
  };
  const inviteRequired = () =>
    new HttpError(403, "invite_required", "This workspace needs a valid invite code to join.");

  route(endpoints.register, async ({ req, body }) => {
    const from = network.callerAddress(req);
    ration("authByAddress", from);
    policy.rationNewHandle(req, body.handle);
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
    const credentials = await policy.newCredentials(body.password, from);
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
    policy.authSucceeded(req, body.handle);
    welcome.greet(user.id);
    return { token, user, knownDevice: policy.newKnownDevice(user.id).id };
  });
}
