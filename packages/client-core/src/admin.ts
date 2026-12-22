import {
  endpoints,
  type AcceptSharedChannelBody,
  type CreateInviteBody,
  type ExperimentalBody,
  type ID,
  type MessageRules,
  type ReportResolution,
  type TimeoutSeconds,
  type User,
  type WelcomeMessage,
} from "@ownbase/protocol";
import { serverPath, type Api } from "./api.js";
import { answerOf, doneOf } from "./answers.js";

/**
 * Looking after the workspace: its people, reports, invites, history of
 * changes, health and copies, and the settings its extensions add. The
 * server refuses whoever may not; invites are the one list anyone may read,
 * their own. Each answers what the server said, or the `ApiError` saying why
 * not.
 */
export class AdminActions {
  constructor(
    private readonly api: Api,
    /** Shows accounts the server just changed, before the socket's copy of the change. */
    private readonly keepUsers: (users: User[]) => void,
  ) {}

  /**
   * Everyone with an account, with when they were last seen, and whether they
   * have two-step sign-in (E11).
   */
  people() {
    return answerOf(async () => (await this.api.call(endpoints.listAllUsers)).users);
  }

  changePerson(
    userId: ID,
    patch: { role?: "member" | "admin"; deactivated?: boolean; canInvite?: boolean },
  ) {
    return doneOf(async () => {
      const { user } = await this.api.call(endpoints.updateUserAdmin, {
        params: { id: userId },
        body: patch,
      });
      this.keepUsers([user]);
    });
  }

  /** A password the person must replace when they next sign in. */
  resetPassword(userId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.resetPassword, { params: { id: userId } }))
          .temporaryPassword,
    );
  }

  /** Turns someone's two-step sign-in off, for one who lost their app and codes. */
  resetTwoStep(userId: ID) {
    return doneOf(() => this.api.call(endpoints.resetTwoStep, { params: { id: userId } }));
  }

  /** Times someone out (K24), or with 0 seconds ends it, giving back what stands then. */
  timeOut(userId: ID, seconds: TimeoutSeconds | 0, reason?: string) {
    return answerOf(
      async () =>
        (
          await this.api.call(endpoints.timeOutUser, {
            params: { id: userId },
            body: { seconds, reason },
          })
        ).timeout,
    );
  }

  transferOwnership(userId: ID) {
    return doneOf(async () => {
      const { owner, previousOwner } = await this.api.call(endpoints.transferOwnership, {
        params: { id: userId },
      });
      this.keepUsers([owner, previousOwner]);
    });
  }

  /** The reported messages waiting for an admin (E12). */
  reports() {
    return answerOf(async () => (await this.api.call(endpoints.listReports)).reports);
  }

  resolveReport(messageId: ID, action: ReportResolution) {
    return doneOf(() =>
      this.api.call(endpoints.resolveReport, { params: { id: messageId }, body: { action } }),
    );
  }

  /** Every invite for an administrator; one's own for everyone else. Newest first. */
  invites() {
    return answerOf(async () => (await this.api.call(endpoints.listInvites)).invites);
  }

  createInvite(body: CreateInviteBody = {}) {
    return answerOf(async () => (await this.api.call(endpoints.createInvite, { body })).invite);
  }

  /** Emails someone an invite of their own, one use for 7 days (G10). */
  emailInvite(email: string) {
    return doneOf(() => this.api.call(endpoints.emailInvite, { body: { email } }));
  }

  /** Already-revoked is not an error. */
  revokeInvite(code: string) {
    return doneOf(() => this.api.call(endpoints.revokeInvite, { params: { code } }));
  }

  /** A page of what administrators have changed, newest first. */
  audit(before?: string) {
    return answerOf(() => this.api.call(endpoints.listAudit, { query: { before } }));
  }

  /** Whether the server is keeping up: sizes, queues and timings, never what is in them (OPS-10). */
  workspaceStatus() {
    return answerOf(() => this.api.call(endpoints.workspaceStatus));
  }

  /** What happened in huddles lately. The server keeps it in memory only. */
  callLog() {
    return answerOf(async () => (await this.api.call(endpoints.callLog)).entries);
  }

  /** Which experimental features are on, for the owner. */
  experimentalSettings() {
    return answerOf(async () => (await this.api.call(endpoints.experimentalSettings)).settings);
  }

  /** Turns the experimental features named on or off; answers all of them as they now are. */
  setExperimental(body: ExperimentalBody) {
    return answerOf(
      async () => (await this.api.call(endpoints.setExperimentalSettings, { body })).settings,
    );
  }

  /** The copy of the workspace its owner can download, if one is being made or kept. */
  workspaceCopy() {
    return answerOf(async () => (await this.api.call(endpoints.workspaceCopy)).copy);
  }

  makeWorkspaceCopy() {
    return answerOf(async () => (await this.api.call(endpoints.makeWorkspaceCopy)).copy);
  }

  /** An address that downloads the ready copy once, within a minute. */
  workspaceCopyUrl(id: string) {
    return answerOf(() => this.api.workspaceCopyUrl(id));
  }

  /** The panels the server's extensions add to Workspace settings (P9). */
  /** How much room the whole workspace's uploads take and have left (F13). */
  storageUsage(signal?: AbortSignal) {
    return answerOf(() => this.api.call(endpoints.storageUsage, {}, { signal }));
  }

  /** What the workspace sends each new member (K26). */
  welcomeMessage() {
    return answerOf(async () => (await this.api.call(endpoints.welcomeMessage)).welcome);
  }

  /** Keeps the welcome message; answers it as the server kept it. */
  setWelcomeMessage(welcome: WelcomeMessage) {
    return answerOf(
      async () => (await this.api.call(endpoints.setWelcomeMessage, { body: welcome })).welcome,
    );
  }

  /** What the workspace checks every message for (K25). */
  messageRules() {
    return answerOf(async () => (await this.api.call(endpoints.messageRules)).rules);
  }

  /** Keeps the message rules; answers them as the server kept them. */
  setMessageRules(rules: MessageRules) {
    return answerOf(
      async () => (await this.api.call(endpoints.setMessageRules, { body: rules })).rules,
    );
  }

  /** Every channel this workspace shares or has shared with another (K32). */
  sharedChannels() {
    return answerOf(async () => (await this.api.call(endpoints.listSharedChannels)).links);
  }

  /** A share code for a channel, for an owner or admin of another workspace to paste. */
  shareChannel(channelId: ID) {
    return answerOf(() => this.api.call(endpoints.shareChannel, { body: { channelId } }));
  }

  /** Uses another workspace's share code, making this side's copy of its channel. */
  acceptSharedChannel(body: AcceptSharedChannelBody) {
    return answerOf(() => this.api.call(endpoints.acceptSharedChannel, { body }));
  }

  /** Stops sharing a channel, or withdraws a code nobody used. */
  stopSharedChannel(linkId: ID) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.stopSharedChannel, { params: { id: linkId } })).link,
    );
  }

  extensionSettings() {
    return answerOf(async () => (await this.api.call(endpoints.extensionSettings)).panels);
  }

  saveExtensionSettings(path: string, values: Record<string, string | boolean>) {
    return doneOf(() => this.api.saveExtensionSettings(path, values));
  }

  /**
   * A settings panel's button, and what it answers, such as a token to show
   * once, or a download as the full address to save it from (P12).
   */
  runSettingsAction(path: string) {
    return answerOf(async () => {
      const answer = await this.api.runSettingsAction(path);
      if (answer.download === undefined) return answer;
      return {
        ...answer,
        download: `${this.api.baseUrl}${serverPath(answer.download, { query: true })}`,
      };
    });
  }
}
