import { endpoints } from "@ownbase/protocol";
import type {
  AppReceive,
  AppScope,
  CreateCommandBody,
  CreateSubscriptionBody,
  ID,
} from "@ownbase/protocol";
import type { Api } from "./api.js";
import { answerOf, doneOf } from "./answers.js";

/**
 * The workspace's apps and what each is given: tokens, webhooks, commands,
 * event subscriptions and the address that answers its buttons and forms.
 * For administrators; nothing here is kept in the workspace's store. Each
 * answers what the server said, or the `ApiError` saying why not.
 */
export class AppActions {
  constructor(
    private readonly api: Api,
    /** Loads the `/` hint list again after commands come or go. */
    private readonly refreshCommands: () => void,
  ) {}

  list() {
    return answerOf(async () => (await this.api.call(endpoints.listApps)).apps);
  }

  /** The bot token comes back once here and is never retrievable again. */
  create(body: { name: string; scopes: AppScope[] }) {
    return answerOf(() => this.api.call(endpoints.createApp, { body }));
  }

  /** Its commands go with it. */
  async remove(appId: ID) {
    const failed = await doneOf(() =>
      this.api.call(endpoints.deleteApp, { params: { id: appId } }),
    );
    this.refreshCommands();
    return failed;
  }

  setScopes(appId: ID, scopes: AppScope[]) {
    return doneOf(() =>
      this.api.call(endpoints.setAppScopes, { params: { id: appId }, body: { scopes } }),
    );
  }

  /** Replaces every bot token the app has; the old ones stop working at once. */
  replaceToken(appId: ID) {
    return answerOf(
      async () => (await this.api.call(endpoints.replaceAppToken, { params: { id: appId } })).token,
    );
  }

  /** The new secret, which requests are signed with from now on. */
  replaceSigningSecret(appId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.replaceSigningSecret, { params: { id: appId } }))
          .signingSecret,
    );
  }

  /** The app's signing secret, after the password is given again (S3). */
  revealSigningSecret(appId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.revealSigningSecret, { params: { id: appId } }))
          .signingSecret,
    );
  }

  /** The app-level token comes back once here; the app's open connections close. */
  replaceAppLevelToken(appId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.replaceAppLevelToken, { params: { id: appId } })).token,
    );
  }

  revokeAppLevelToken(appId: ID) {
    return doneOf(() => this.api.call(endpoints.revokeAppLevelToken, { params: { id: appId } }));
  }

  /**
   * Going back to URLs is refused while a command or subscription has none,
   * with a message naming them.
   */
  setReceive(appId: ID, receive: AppReceive) {
    return doneOf(() =>
      this.api.call(endpoints.setAppReceive, { params: { id: appId }, body: { receive } }),
    );
  }

  setInteractivityUrl(appId: ID, url: string) {
    return doneOf(() =>
      this.api.call(endpoints.setInteractivityUrl, { params: { id: appId }, body: { url } }),
    );
  }

  createWebhook(appId: ID, channelId: ID) {
    return answerOf(() =>
      this.api.call(endpoints.createWebhook, { params: { id: appId }, body: { channelId } }),
    );
  }

  /** A new URL for the same webhook and channel; the old URL stops working. */
  replaceWebhookUrl(webhookId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.replaceWebhookUrl, { params: { id: webhookId } })).url,
    );
  }

  removeWebhook(webhookId: ID) {
    return doneOf(() => this.api.call(endpoints.deleteWebhook, { params: { id: webhookId } }));
  }

  /** Posts to an incoming webhook's URL as any other tool would, so a test proves the URL works. */
  postToWebhook(url: string, payload: { text: string }) {
    return doneOf(() => this.api.postToWebhook(url, payload));
  }

  createCommand(appId: ID, body: CreateCommandBody) {
    return answerOf(async () => {
      const { command } = await this.api.call(endpoints.createCommand, {
        params: { id: appId },
        body,
      });
      this.refreshCommands();
      return command;
    });
  }

  removeCommand(commandId: ID) {
    return doneOf(async () => {
      await this.api.call(endpoints.deleteCommand, { params: { id: commandId } });
      this.refreshCommands();
    });
  }

  /** A command whose app failed answers `ok: false` with why, in `message`. */
  runCommand(channelId: ID, text: string) {
    return answerOf(() =>
      this.api.call(endpoints.runCommand, { params: { id: channelId }, body: { text } }),
    );
  }

  /** The server calls the URL to verify it before this resolves. */
  subscribe(appId: ID, body: CreateSubscriptionBody) {
    return doneOf(() =>
      this.api.call(endpoints.createSubscription, { params: { id: appId }, body }),
    );
  }

  retrySubscription(subscriptionId: ID) {
    return doneOf(() =>
      this.api.call(endpoints.retrySubscription, { params: { id: subscriptionId } }),
    );
  }

  removeSubscription(subscriptionId: ID) {
    return doneOf(() =>
      this.api.call(endpoints.deleteSubscription, { params: { id: subscriptionId } }),
    );
  }
}
