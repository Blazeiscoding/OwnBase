import { endpoints, linkChannelNames, type ID, type User } from "@ownbase/protocol";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import type { Posting } from "../messages/posting.js";

/**
 * The welcome message (K26): words an owner or admin wrote, which the
 * workspace sends each new member as a direct message, once.
 *
 * It comes from the workspace's own account, a bot nobody signs in as, named
 * after the workspace and made the first time a welcome goes. A member account
 * is held for one as it is made, and sent it as it first signs in: at once for
 * someone who joins, later for one made by SCIM. Guests are never held one.
 */
export function registerWelcome(ctx: ServerContext, { posting }: { posting: Posting }) {
  const { store, settings, route, mutate, log } = ctx;

  /** A handle for the workspace's account that no person has. */
  const senderHandle = (): string => {
    let handle = "workspace";
    for (let n = 2; store.people.handleTaken(handle); n++) handle = `workspace-${n}`;
    return handle;
  };

  route(endpoints.welcomeMessage, async () => ({ welcome: settings.get("welcome") }));

  route(endpoints.setWelcomeMessage, async ({ user: me, body }) => {
    const welcome = { enabled: body.enabled, text: body.text.trim() };
    if (welcome.enabled && !welcome.text)
      throw new HttpError(400, "welcome_empty", "Write the welcome message before turning it on.");
    store.transaction(() => {
      settings.set("welcome", welcome);
      store.audit.record({
        actorId: me.id,
        action: "workspace.welcome_changed",
        targetType: "workspace",
        targetId: null,
        details: { enabled: welcome.enabled },
      });
    });
    return { welcome };
  });

  /**
   * The workspace's own account, made the first time it is wanted and named
   * after the workspace: the welcome's sender, and call notes' (K30b).
   */
  const account = (): User => mutate((emit) => senderWith(emit));

  const senderWith = (
    emit: (event: { type: "user.joined" | "user.updated"; user: User }) => void,
  ): User => {
    const name = settings.get("workspaceName");
    const kept = settings.get("welcomeSender");
    let sender = kept ? store.people.get(kept) : null;
    if (!sender) {
      // No password matches an empty hash: nothing signs in as it.
      const id = store.apps.createBotUser(senderHandle(), name, "", "").id;
      sender = store.people.get(id)!;
      settings.set("welcomeSender", sender.id);
      emit({ type: "user.joined", user: sender });
    } else if (sender.displayName !== name) {
      // It speaks for the workspace, so it goes by the workspace's name now.
      sender = store.people.update(sender.id, { displayName: name });
      emit({ type: "user.updated", user: sender });
    }
    return sender;
  };

  /** The direct message between the workspace's account and `member`, made as needed. */
  const conversationWith = (member: User): ID =>
    mutate((emit) => {
      const sender = senderWith(emit);
      const memberIds = [sender.id, member.id].sort();
      const dmKey = memberIds.join(":");
      const existing = store.channels.findDmByKey(dmKey);
      if (existing) return existing.id;
      const channel = store.channels.create({
        type: "dm",
        creatorId: sender.id,
        memberIds,
        dmKey,
      });
      emit({ type: "channel.created", channel });
      return channel.id;
    });

  /**
   * Sends `userId` the welcome if one waits for it. Called as an account signs
   * in; a welcome that cannot go is logged, and never stops the sign-in.
   */
  const greet = (userId: ID): void => {
    try {
      if (!store.people.takeWelcome(userId)) return;
      const welcome = settings.get("welcome");
      const member = store.people.get(userId);
      if (!welcome.enabled || !welcome.text || !member || member.role === "guest") return;
      const channelId = conversationWith(member);
      const sender = settings.get("welcomeSender")!;
      posting.post({
        poster: { kind: "workspace", botUserId: sender },
        channelId,
        text: linkChannelNames(
          welcome.text,
          store.channels.all().filter((c) => c.type === "public" && !c.archived),
        ),
        threadRootId: null,
        nonce: null,
        fileIds: [],
      });
    } catch (err) {
      log.error({ err }, "could not send a new member the welcome message");
    }
  };

  return {
    greet,
    account,
    /** Holds a welcome for a member account just made; call it in the same transaction. */
    hold: (user: User) => {
      if (user.role !== "guest" && !user.isBot) store.people.holdWelcome(user.id);
    },
  };
}

export type Welcome = ReturnType<typeof registerWelcome>;
