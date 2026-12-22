import { endpoints, PROTOCOL_VERSION, type ServerInfo } from "@ownbase/protocol";
import type { Channels } from "../channels/feature.js";
import type { ServerContext } from "../core/context.js";
import { SERVER_BUILD, SERVER_VERSION } from "../version.js";
import type { Welcome } from "../welcome/feature.js";
import { registerGuests } from "./guests.js";
import { registerInvites } from "./invites.js";
import { passwordPolicy } from "./passwordPolicy.js";
import { memberMaker, registerJoining } from "./register.js";
import { registerSessions, sessionStarter } from "./sessions.js";
import { registerSignIn } from "./signIn.js";
import { registerTwoStep } from "./twoStep.js";

/**
 * Accounts: joining, guests, signing in and out, two-step sign-in, passwords,
 * sessions and invites, each in its own file, with every password going
 * through one policy (passwordPolicy.ts). Also what the server says about
 * itself before anyone signs in.
 */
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
  const { opts, store, settings, route, network } = ctx;
  const extensions = opts.extensions ?? [];
  const policy = passwordPolicy(ctx);
  const startSession = sessionStarter(ctx);
  const makeMember = memberMaker(ctx, { joinPublicChannels, welcome });

  registerJoining(ctx, { policy, startSession, makeMember, welcome });
  registerGuests(ctx, { policy, startSession, makeMember, welcome });
  registerSignIn(ctx, { policy, startSession, welcome });
  registerSessions(ctx);
  registerTwoStep(ctx, { policy });
  registerInvites(ctx);

  /** Ways to sign in the extensions offer, and who may still use a password (P9). */
  const signInInfo = (): ServerInfo["signIn"] => {
    const methods = extensions.flatMap((extension) => extension.signInMethods?.() ?? []);
    const ownerOnly = policy.singleSignOnRequired();
    return methods.length || ownerOnly
      ? { methods, passwords: ownerOnly ? "owner_only" : "everyone" }
      : undefined;
  };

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
