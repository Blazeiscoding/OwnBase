import {
  endpoints,
  type ID,
  type PushSubscriptionBody,
  type SignInConnection,
  type SignInMethod,
} from "@ownbase/protocol";
import { serverPath, type Api, type SecondProof } from "./api.js";
import { answerOf, doneOf } from "./answers.js";

/**
 * The signed-in account's own settings: its devices, password, two-step
 * sign-in, linked ways of signing in, and the storage it uses. Nothing here
 * is kept in the workspace's store, so each answers as the server does: what
 * it said, or the `ApiError` saying why not.
 */
export class AccountActions {
  constructor(private readonly api: Api) {}

  sessions() {
    return answerOf(async () => (await this.api.call(endpoints.listSessions)).sessions);
  }

  signOutDevice(sessionId: ID) {
    return doneOf(() => this.api.call(endpoints.revokeSession, { params: { id: sessionId } }));
  }

  signOutOtherDevices() {
    return doneOf(() => this.api.call(endpoints.revokeOtherSessions));
  }

  changePassword(currentPassword: string, newPassword: string) {
    return doneOf(() =>
      this.api.call(endpoints.changePassword, { body: { currentPassword, newPassword } }),
    );
  }

  /**
   * Has `ask` show a prompt whenever a change needs the person to show it is
   * them, as changing the workspace does ten minutes after signing in. It
   * answers true once `confirmPassword` has gone through, and the change is
   * sent again. The function returned stops it.
   */
  confirmWith(ask: () => Promise<boolean>): () => void {
    this.api.confirmWith(ask);
    return () => this.api.confirmWith(null);
  }

  /**
   * Shows the server this is the account's owner, for the next ten minutes'
   * changes. An account with two-step sign-in gives its `second` proof too (S3).
   */
  confirmPassword(password: string, second?: SecondProof) {
    return doneOf(() =>
      this.api.call(endpoints.confirmPassword, { body: { password, ...second } }),
    );
  }

  /**
   * Keeps a guest's identity as an account. Every guest session ends, this
   * one included; the token returned replaces it.
   */
  keepAsAccount(body: { handle: string; password: string }) {
    return answerOf(() => this.api.call(endpoints.createAccountFromGuest, { body }));
  }

  /** The server's public key, which this browser subscribes to pushes with. */
  pushKey() {
    return answerOf(async () => (await this.api.call(endpoints.pushKey)).publicKey);
  }

  /** Has the server push to this browser while OwnBase is closed, for this session. */
  keepPushSubscription(body: PushSubscriptionBody) {
    return doneOf(() => this.api.call(endpoints.addPushSubscription, { body }));
  }

  /** Stops pushes to this browser. */
  stopPushes() {
    return doneOf(() => this.api.call(endpoints.removePushSubscription));
  }

  /** This account's own uploads, and whether the workspace is running out of room (F13). */
  myStorageUsage(signal?: AbortSignal) {
    return answerOf(() => this.api.call(endpoints.myStorageUsage, {}, { signal }));
  }

  /** Whether this account asks for a code at sign-in, and how many recovery codes it has left (E11). */
  twoStep() {
    return answerOf(() => this.api.call(endpoints.twoStep));
  }

  /**
   * Starts setting two-step sign-in up (E11): a new key, and the address an
   * authenticator app scans for it. Nothing changes until `enableTwoStep`.
   */
  startTwoStep(password: string) {
    return answerOf(() => this.api.call(endpoints.startTwoStep, { body: { password } }));
  }

  /** The recovery codes, shown once. */
  enableTwoStep(code: string) {
    return answerOf(
      async () => (await this.api.call(endpoints.enableTwoStep, { body: { code } })).recoveryCodes,
    );
  }

  newRecoveryCodes(password: string, second?: SecondProof) {
    return answerOf(
      async () =>
        (await this.api.call(endpoints.newRecoveryCodes, { body: { password, ...second } }))
          .recoveryCodes,
    );
  }

  disableTwoStep(password: string, second?: SecondProof) {
    return doneOf(() => this.api.call(endpoints.disableTwoStep, { body: { password, ...second } }));
  }

  /**
   * This account's email address (G10), or null where the server sends no
   * email and there is nothing to set.
   */
  emailAddress() {
    return answerOf(async () => {
      const info = await this.api.call(endpoints.serverInfo);
      return info.email ? await this.api.call(endpoints.emailAddress) : null;
    });
  }

  /**
   * Mails a link to confirm `email`, which counts once it is opened (G10).
   * No password from an account that signs in by single sign-on alone: the
   * workspace asks it to sign in again instead (P9).
   */
  setEmailAddress(email: string, password: string | undefined, second?: SecondProof) {
    return doneOf(() =>
      this.api.call(endpoints.setEmailAddress, { body: { email, password, ...second } }),
    );
  }

  removeEmailAddress() {
    return doneOf(() => this.api.call(endpoints.removeEmailAddress));
  }

  /** Mails a new link to the address waiting to be confirmed (G10). */
  resendEmailLink() {
    return doneOf(() => this.api.call(endpoints.resendEmailLink));
  }

  /**
   * The ways of signing in this account can link (P9), whether each is
   * linked, and whether passwords are kept for the owner alone.
   */
  linkedSignIns() {
    return answerOf(async () => {
      const info = await this.api.call(endpoints.serverInfo);
      const methods = (info.signIn?.methods ?? []).filter((m) => m.connect);
      const states = await Promise.all(
        methods.map(async (m) => [m.id, await this.api.signInConnection(m.connect!)] as const),
      );
      return {
        ownerPasswordsOnly: info.signIn?.passwords === "owner_only",
        methods,
        links: Object.fromEntries(states) as Record<string, SignInConnection>,
      };
    });
  }

  /**
   * The address that links this account to `method`, to open in a browser.
   * Where the server first mails a code (S3), where it went and the attempt
   * to send back with it, as `proof`.
   */
  linkSignInUrl(method: SignInMethod, proof?: { attempt: string; code: string }) {
    return answerOf(async (): Promise<string | { emailed: string; attempt: string }> => {
      const answer = await this.api.connectSignIn(method.connect!, proof);
      if (!("url" in answer)) return { emailed: answer.emailed, attempt: answer.attempt };
      return `${this.api.baseUrl}${serverPath(answer.url, { query: true })}`;
    });
  }

  /** Whether `method` is still linked, as the server now has it. */
  unlinkSignIn(method: SignInMethod) {
    return answerOf(() => this.api.disconnectSignIn(method.connect!));
  }
}
