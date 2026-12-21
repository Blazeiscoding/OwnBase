import { createReadStream } from "node:fs";
import { join } from "node:path";
import { PHONE_MAX, TITLE_MAX, oneLine, planMembers, registerBody } from "@ownbase/protocol";
import { guardedFetch, OutboundError, postToUrl } from "./outbound.js";
import type { Accounts } from "./accounts/feature.js";
import type { Email } from "./email/feature.js";
import { setDeactivated } from "./admin/members.js";
import { hashPassword } from "./auth.js";
import type { ServerContext } from "./core/context.js";
import type { Welcome } from "./welcome/feature.js";
import { HttpError } from "./httpError.js";
import { secretToken } from "./ids.js";

/** The handle and name an extension gives a member, by the rules joining holds them to. */
const memberName = registerBody.pick({ handle: true, displayName: true });

/**
 * The server's extensions (P6), such as ee/'s single sign-on (P9): each is
 * registered after the server's own routes, with what it may use of the
 * server, chiefly a way to make members and sign them in its own way.
 */
export async function registerExtensions(
  ctx: ServerContext,
  {
    accounts,
    welcome,
    email,
  }: {
    accounts: Pick<Accounts, "makeMember" | "startSession">;
    welcome: Pick<Welcome, "greet">;
    email: Pick<Email, "on" | "sendCode">;
  },
) {
  const { opts, app, store, settings, route, mutate, network, lifecycle, ticketFor, ration } = ctx;
  const filesDir = opts.dataDir === ":memory:" ? null : join(opts.dataDir, "files");

  /** A member made by an extension, such as single sign-on's first sign-in (P9). */
  const createMember = async (input: { handle: string; displayName: string }) => {
    const named = memberName.safeParse(input);
    if (!named.success)
      throw new HttpError(
        400,
        "invalid_request",
        "That is not a username or name a member can have.",
      );
    // Nobody knows it: the account signs in the extension's way.
    const credentials = await hashPassword(secretToken());
    return mutate((emit) => {
      if (store.people.count() === 0)
        throw new HttpError(409, "workspace_unclaimed", "The workspace has no owner yet.");
      if (store.people.handleTaken(named.data.handle)) throw new HttpError(409, "handle_taken");
      return accounts.makeMember(emit, {
        ...named.data,
        passwordHash: credentials.hash,
        salt: credentials.salt,
        role: "member",
      });
    });
  };

  /** A person changed by an extension, such as SCIM provisioning deactivating someone who left (P10). */
  const updateMember = (
    id: string,
    patch: { displayName?: string; deactivated?: boolean; title?: string; phone?: string },
    by: string,
  ) => {
    // What a provider sends is cut to fit rather than refused (K27).
    const profile = {
      ...(patch.title !== undefined ? { title: oneLine(patch.title).slice(0, TITLE_MAX) } : {}),
      ...(patch.phone !== undefined ? { phone: oneLine(patch.phone).slice(0, PHONE_MAX) } : {}),
    };
    if (
      patch.displayName !== undefined &&
      !memberName.shape.displayName.safeParse(patch.displayName).success
    )
      throw new HttpError(400, "invalid_request", "That is not a name a member can have.");
    return mutate((emit, afterCommit) => {
      const target = store.people.get(id);
      if (!target || target.isBot) throw new HttpError(404, "user_not_found");
      // The owner is the way back in when everything else fails.
      if (patch.deactivated && target.role === "owner")
        throw new HttpError(
          403,
          "owner_is_protected",
          "The workspace's owner cannot be deactivated.",
        );
      let updated = store.people.update(id, { displayName: patch.displayName, ...profile });
      if (patch.deactivated !== undefined)
        updated = setDeactivated(ctx, afterCommit, target, patch.deactivated, { extension: by });
      if (
        updated.displayName !== target.displayName ||
        updated.deactivated !== target.deactivated ||
        updated.title !== target.title
      )
        emit({ type: "user.updated", user: updated });
      return updated;
    });
  };

  for (const extension of opts.extensions ?? []) {
    await extension.register?.({
      route,
      memberCount: () => planMembers(store.people.list()),
      log: app.log.child({ extension: extension.name }),
      storage: settings.extensionStorage(extension.name),
      users: {
        get: (id) => store.people.get(id),
        list: () => store.people.list(),
        byHandle: (handle) => {
          const auth = store.people.authByHandle(handle.toLowerCase());
          if (!auth) return null;
          const { passwordHash: _p, salt: _s, ...user } = auth;
          return user;
        },
        handleTaken: (handle) => store.people.handleTaken(handle.toLowerCase()),
        create: createMember,
        update: updateMember,
      },
      startSession: (userId, req) => {
        const user = store.people.get(userId);
        if (!user || user.deactivated) throw new HttpError(401, "invalid_credentials");
        const token = accounts.startSession(req, user.id);
        // One made by SCIM was held a welcome until now (K26).
        welcome.greet(user.id);
        return { token, user };
      },
      rationSignIn: (req) => ration("ssoByAddress", network.callerAddress(req)),
      publicUrl: () => network.publicUrl(),
      email: { on: () => email.on() && !opts.isolated, sendCode: email.sendCode },
      audit: {
        record: ({ actorId, did, details }) =>
          store.audit.record({
            actorId,
            action: "extension.action",
            targetType: "workspace",
            targetId: null,
            details: { ...details, did },
          }),
        after: (afterId, limit) => store.audit.after(afterId, limit),
        onRecord: (listener) => store.audit.onRecord(listener),
      },
      messages: { recorded: (query) => store.messages.recorded(query) },
      channels: { list: () => store.channels.all() },
      files: {
        // Ids are ULIDs, so a name never leaves the folder; checked all the same.
        open: (id) =>
          filesDir && /^[0-9A-Za-z]+$/.test(id) ? createReadStream(join(filesDir, id)) : null,
      },
      post: async (url, body, { contentType, headers }) => {
        if (opts.isolated)
          throw new OutboundError(
            "blocked_host",
            "this is an isolated copy of the workspace, which contacts nothing outside",
          );
        const res = await postToUrl(url, body, contentType, {
          allowPrivate: opts.allowPrivateHooks,
          signal: lifecycle.signal,
          ...(headers ? { headers } : {}),
        });
        return { status: res.status, body: res.body };
      },
      fetch: opts.refusePrivateAddresses
        ? guardedFetch({ signal: lifecycle.signal, timeoutMs: 10_000, maxBytes: 1024 * 1024 })
        : (input, init) => fetch(input, init),
      ticketFor,
    });
  }
}
