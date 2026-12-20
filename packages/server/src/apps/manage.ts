import { endpoints } from "@ownbase/protocol";
import { hashPassword, hashToken } from "../auth.js";
import { requireChannelAccess, type ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import { secretToken } from "../ids.js";
import type { AppCalls } from "./calls.js";
import type { EventDeliveries } from "./deliveries.js";
import type { AppSockets } from "./sockets.js";

/**
 * The host of a URL an admin gave an app, for the audit log. The whole URL
 * stays out: webhook and callback URLs often carry a secret in their path.
 */
export const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** A URL the request must give, for an app that is sent things by URL. */
export const requireUrl = (url: string | undefined): string => {
  if (!url) throw new HttpError(400, "url_required", "Give the URL this app is sent it at.");
  return url;
};

/** The app's way of receiving changed while a request about it waited. */
const receiveChanged = () =>
  new HttpError(
    409,
    "receive_changed",
    "How this app receives changed while this was being saved. Try again.",
  );

/**
 * Refuses a switch back to URLs while something of the app's has none: a
 * command by its name, or `events` for a subscription.
 */
const urlsMissing = (missing: string[]) => {
  const named = missing.map((name) => (name === "events" ? "its event subscription" : name));
  const one = named.length === 1;
  return new HttpError(
    409,
    "urls_missing",
    `${named.join(" and ")} ${one ? "has" : "have"} no URL. Remove ${one ? "it" : "them"}, switch to URLs, then add ${one ? "it" : "them"} again with a URL.`,
  );
};

/**
 * What an administrator does to apps: making them, their scopes and secrets,
 * their incoming webhooks, the URL their buttons and forms call, and the
 * event subscriptions they are sent.
 */
export function registerAppManagement(
  ctx: ServerContext,
  deps: {
    calls: AppCalls;
    deliveries: EventDeliveries;
    sockets: AppSockets;
  },
) {
  const { store, route, requireUser, mutate } = ctx;
  const { calls, deliveries, sockets } = deps;

  /** A handle for the app's bot user that cannot collide with a person's. */
  const botHandle = (name: string): string => {
    const base =
      name
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/g, "-")
        .replaceAll(/^-|-$/g, "")
        .slice(0, 24) || "bot";
    // "Deploy Bot" is @deploy-bot, not @deploy-bot-bot.
    const stem = base === "bot" || base.endsWith("-bot") ? base : `${base}-bot`;
    let handle = stem;
    let n = 2;
    while (store.people.handleTaken(handle)) handle = `${stem}-${n++}`;
    return handle;
  };

  route(endpoints.createApp, async ({ req, user: me, body }) => {
    // A bot posts as a real (non-human) user, so messages render normally.
    const credentials = await hashPassword(secretToken());
    requireUser(req);
    return mutate((emit) => {
      const { hash, salt } = credentials;
      const bot = store.apps.createBotUser(botHandle(body.name), body.name, hash, salt);
      const signingSecret = secretToken();
      const created = store.apps.create({
        name: body.name,
        botUserId: bot.id,
        createdBy: me.id,
        signingSecret,
        scopes: body.scopes,
      });

      const token = secretToken("xoxb-");
      store.apps.addToken(created.id, hashToken(token));
      store.audit.record({
        actorId: me.id,
        action: "app.created",
        targetType: "app",
        targetId: created.id,
        details: { name: created.name, scopes: created.scopes.join(", ") },
      });
      emit({ type: "user.joined", user: bot });

      // The bot token is shown once and only stored hashed; the signing secret
      // stays readable to admins because verification needs the key itself.
      return { app: created, botUser: bot, token, signingSecret };
    });
  });

  route(endpoints.listApps, async () => ({
    apps: store.apps.list().map((a) => ({
      ...a,
      webhooks: store.apps.listWebhooks(a.id),
      commands: store.apps.listCommands(a.id),
      subscriptions: store.apps.listSubscriptions(a.id),
      hasAppToken: store.apps.hasAppLevelToken(a.id),
      sockets: sockets.count(a.id),
    })),
  }));

  route(endpoints.setAppScopes, async ({ user: me, body, params }) =>
    store.transaction(() => {
      const target = store.apps.get(params.id);
      if (!target) throw new HttpError(404, "not_found");
      const before = target.scopes;
      store.apps.setScopes(target.id, body.scopes);
      const after = store.apps.get(target.id)!;
      const added = after.scopes.filter((scope) => !before.includes(scope));
      const removed = before.filter((scope) => !after.scopes.includes(scope));
      if (added.length > 0 || removed.length > 0) {
        store.audit.record({
          actorId: me.id,
          action: "app.scopes_changed",
          targetType: "app",
          targetId: target.id,
          details: { name: target.name, added: added.join(", "), removed: removed.join(", ") },
        });
      }
      return { app: after };
    }),
  );

  route(endpoints.replaceAppToken, async ({ req, user: me, params }) => {
    const target = store.apps.get(params.id);
    if (!target) throw new HttpError(404, "not_found");
    const token = secretToken("xoxb-");
    store.transaction(() => {
      store.apps.replaceTokens(target.id, hashToken(token));
      store.audit.record({
        actorId: me.id,
        action: "app.token_replaced",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name },
      });
    });
    req.log.info({ appId: target.id, by: me.id }, "app bot token replaced");
    return { token };
  });

  route(endpoints.replaceAppLevelToken, async ({ req, user: me, params }) => {
    const target = store.apps.get(params.id);
    if (!target) throw new HttpError(404, "not_found");
    const token = secretToken("xapp-");
    store.transaction(() => {
      store.apps.setAppLevelToken(target.id, hashToken(token));
      store.audit.record({
        actorId: me.id,
        action: "app.app_token_replaced",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name },
      });
    });
    // As with the bot token: a replaced token is one that may have leaked,
    // so what was opened with it goes now rather than at its next reconnect.
    sockets.close(target.id, "link_disabled");
    req.log.info({ appId: target.id, by: me.id }, "app-level token replaced");
    return { token };
  });

  route(endpoints.revokeAppLevelToken, async ({ req, user: me, params }) => {
    const target = store.apps.get(params.id);
    if (!target) throw new HttpError(404, "not_found");
    store.transaction(() => {
      store.apps.setAppLevelToken(target.id, null);
      store.audit.record({
        actorId: me.id,
        action: "app.app_token_revoked",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name },
      });
    });
    sockets.close(target.id, "link_disabled");
    req.log.info({ appId: target.id, by: me.id }, "app-level token revoked");
    return { ok: true };
  });

  route(endpoints.setAppReceive, async ({ user: me, body, params }) => {
    const app = store.transaction(() => {
      const target = store.apps.get(params.id);
      if (!target) throw new HttpError(404, "not_found");
      if (target.receive === body.receive) return target;
      if (body.receive === "url") {
        // Their URLs were never given, nor checked with url_verification,
        // so there is nowhere to post them.
        const missing = store.apps.withoutUrl(target.id);
        if (missing.length > 0) throw urlsMissing(missing);
      }
      store.apps.setReceive(target.id, body.receive);
      store.audit.record({
        actorId: me.id,
        action: "app.receive_changed",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name, receive: body.receive },
      });
      return store.apps.get(target.id)!;
    });
    if (app.receive === "url") sockets.close(app.id, "link_disabled");
    // What waited for the other way goes out this way now.
    deliveries.soon();
    return { app };
  });

  route(endpoints.replaceSigningSecret, async ({ req, user: me, params }) => {
    const target = store.apps.get(params.id);
    if (!target) throw new HttpError(404, "not_found");
    const signingSecret = secretToken();
    store.transaction(() => {
      store.apps.setSigningSecret(target.id, signingSecret);
      store.audit.record({
        actorId: me.id,
        action: "app.signing_secret_replaced",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name },
      });
    });
    req.log.info({ appId: target.id, by: me.id }, "app signing secret replaced");
    return { signingSecret };
  });

  route(endpoints.revealSigningSecret, async ({ req, user: me, params }) => {
    const target = store.apps.get(params.id);
    const signingSecret = target && store.apps.signingSecret(target.id);
    if (!target || !signingSecret) throw new HttpError(404, "not_found");
    store.audit.record({
      actorId: me.id,
      action: "app.signing_secret_shown",
      targetType: "app",
      targetId: target.id,
      details: { name: target.name },
    });
    req.log.info({ appId: target.id, by: me.id }, "app signing secret shown");
    return { signingSecret };
  });

  route(endpoints.deleteApp, async ({ user: me, params }) => {
    const target = store.apps.get(params.id);
    if (!target) throw new HttpError(404, "not_found");
    store.transaction(() => {
      store.apps.delete(target.id);
      store.audit.record({
        actorId: me.id,
        action: "app.deleted",
        targetType: "app",
        targetId: target.id,
        details: { name: target.name },
      });
    });
    sockets.close(target.id, "link_disabled");
    return { ok: true };
  });

  // ---------- incoming webhooks ----------

  route(endpoints.createWebhook, async ({ user: me, body, params }) => {
    const owner = store.apps.get(params.id);
    if (!owner) throw new HttpError(404, "not_found");
    const channel = requireChannelAccess(store, body.channelId, me);

    const token = secretToken();
    const webhook = mutate((emit) => {
      const created = store.apps.createWebhook({
        appId: owner.id,
        channelId: channel.id,
        tokenHash: hashToken(token),
      });
      store.audit.record({
        actorId: me.id,
        action: "webhook.created",
        targetType: "webhook",
        targetId: created.id,
        details: { appId: owner.id, name: owner.name, channelId: channel.id },
      });
      // The bot must be in the channel to post to it.
      if (store.channels.addMember(channel.id, owner.botUserId)) {
        emit({ type: "member.joined", channelId: channel.id, userId: owner.botUserId });
      }
      return created;
    });
    return { webhook, url: `/hooks/${token}` };
  });

  route(endpoints.replaceWebhookUrl, async ({ req, user: me, params }) => {
    const token = secretToken();
    const webhook = store.transaction(() => {
      const replaced = store.apps.replaceWebhookToken(params.id, hashToken(token));
      if (replaced) {
        store.audit.record({
          actorId: me.id,
          action: "webhook.url_replaced",
          targetType: "webhook",
          targetId: replaced.id,
          details: {
            appId: replaced.appId,
            name: store.apps.get(replaced.appId)?.name ?? null,
            channelId: replaced.channelId,
          },
        });
      }
      return replaced;
    });
    if (!webhook) throw new HttpError(404, "not_found");
    req.log.info(
      { webhookId: webhook.id, appId: webhook.appId, by: me.id },
      "webhook url replaced",
    );
    return { webhook, url: `/hooks/${token}` };
  });

  route(endpoints.deleteWebhook, async ({ user: me, params }) => {
    const deleted = store.transaction(() => {
      const webhook = store.apps.getWebhook(params.id);
      if (!webhook || !store.apps.deleteWebhook(webhook.id)) return false;
      store.audit.record({
        actorId: me.id,
        action: "webhook.deleted",
        targetType: "webhook",
        targetId: webhook.id,
        details: {
          appId: webhook.appId,
          name: store.apps.get(webhook.appId)?.name ?? null,
          channelId: webhook.channelId,
        },
      });
      return true;
    });
    if (!deleted) throw new HttpError(404, "not_found");
    return { ok: true };
  });

  // ---------- where buttons and forms are sent ----------

  route(endpoints.setInteractivityUrl, async ({ req, body, params }) => {
    const owner = store.apps.get(params.id);
    if (!owner) throw new HttpError(404, "not_found");

    const record = (url: string) =>
      store.transaction(() => {
        // Verification waited on another server; access and the app may have
        // changed while this request was away from the event loop.
        const me = requireUser(req);
        const current = store.apps.get(owner.id);
        if (!current) throw new HttpError(404, "not_found");
        store.apps.setInteractivityUrl(current.id, url);
        store.audit.record({
          actorId: me.id,
          action: "app.interactivity_url_changed",
          targetType: "app",
          targetId: current.id,
          details: url
            ? { name: current.name, host: hostOf(url) }
            : { name: current.name, cleared: true },
        });
        return store.apps.get(current.id)!;
      });
    if (!body.url) {
      return { app: record("") };
    }
    await calls.verifyCallbackUrl(body.url, owner.id);
    return { app: record(body.url) };
  });

  // ---------- outgoing event subscriptions ----------

  route(endpoints.createSubscription, async ({ req, body, params }) => {
    const owner = store.apps.get(params.id);
    if (!owner) throw new HttpError(404, "not_found");

    // An app on Socket Mode is sent its events over its sockets: no URL,
    // so nothing to check.
    const url = owner.receive === "socket" ? "" : requireUrl(body.url);
    if (url) await calls.verifyCallbackUrl(url, owner.id);

    const subscription = store.transaction(() => {
      const me = requireUser(req);
      const current = store.apps.get(owner.id);
      if (!current) throw new HttpError(404, "not_found");
      if (current.receive !== owner.receive) throw receiveChanged();
      const created = store.apps.createSubscription({
        appId: current.id,
        url,
        eventTypes: body.eventTypes ?? [],
      });
      store.audit.record({
        actorId: me.id,
        action: "subscription.created",
        targetType: "subscription",
        targetId: created.id,
        details: url
          ? { appId: current.id, name: current.name, host: hostOf(url) }
          : { appId: current.id, name: current.name },
      });
      return created;
    });
    return { subscription };
  });

  route(endpoints.deleteSubscription, async ({ user: me, params }) => {
    const deleted = store.transaction(() => {
      const subscription = store.apps.getSubscription(params.id);
      if (!subscription || !store.apps.deleteSubscription(subscription.id)) return false;
      store.audit.record({
        actorId: me.id,
        action: "subscription.deleted",
        targetType: "subscription",
        targetId: subscription.id,
        details: {
          appId: subscription.appId,
          name: store.apps.get(subscription.appId)?.name ?? null,
          ...(subscription.url ? { host: hostOf(subscription.url) } : {}),
        },
      });
      return true;
    });
    if (!deleted) throw new HttpError(404, "not_found");
    return { ok: true };
  });

  route(endpoints.retrySubscription, async ({ user: me, params }) => {
    const subscription = store.apps.getSubscription(params.id);
    if (!subscription) throw new HttpError(404, "not_found");
    const { retried, waiting } = store.transaction(() => {
      const result = store.deliveries.retryFailed(subscription.id);
      store.audit.record({
        actorId: me.id,
        action: "subscription.retried",
        targetType: "subscription",
        targetId: subscription.id,
        details: {
          appId: subscription.appId,
          name: store.apps.get(subscription.appId)?.name ?? null,
          retried: result.retried,
          waiting: result.waiting,
        },
      });
      return result;
    });
    deliveries.soon();
    return { ok: true, retried, waiting };
  });
}
