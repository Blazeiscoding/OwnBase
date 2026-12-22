import {
  endpoint,
  endpoints,
  extensionRoutes,
  type AccessPolicy,
  type Endpoint,
  type WorkspacePermissions,
  type ChannelPrefsBody,
  type CreateChannelBody,
  type CreateUserGroupBody,
  type ID,
  type NotifyLevel,
  type NotifySchedule,
  type RegisterBody,
  type ReportReason,
  type ScheduleMessageBody,
  type SearchSort,
  type SendMessageBody,
  type UpdateChannelBody,
  type UpdateMeBody,
  type UpdateUserGroupBody,
} from "@ownbase/protocol";
import { ApiError, Transport, type CallArgs } from "./transport.js";
import { descriptionOf } from "./describedPicture.js";
import { voiceOf } from "./voiceFile.js";

export { ApiError };
export type { AppDetail, CommandHint, LoginResult, SignedIn } from "@ownbase/protocol";

/**
 * What an account with two-step sign-in gives with its password when it
 * shows again that it is its owner (S3): a code from its app, or a recovery code.
 */
export type SecondProof = { code: string } | { recoveryCode: string };

/**
 * A path the server gave for one of its own routes, with a query only where
 * `query` allows one. Anything else is refused before this client sends it a
 * session or opens it.
 */
export function serverPath(path: string, { query = false } = {}): string {
  const match = /^\/api\/[A-Za-z0-9/_-]*(\?[A-Za-z0-9=&_-]*)?$/.exec(path);
  if (!match || (match[1] !== undefined && !query)) throw new ApiError(502, "invalid_response");
  return path;
}

/** A one-time download ticket, before it is put in an address. */
function ticket(result: { token: unknown }): string {
  if (typeof result.token !== "string" || !/^[a-f0-9]{64}$/.test(result.token))
    throw new ApiError(502, "invalid_response");
  return result.token;
}

/**
 * A workspace server's REST API, a method for each endpoint in `endpoints`.
 * Paths, bodies, answers and timeouts all come from there.
 */
export class Api {
  private readonly http: Transport;

  constructor(baseUrl: string, token: string | null = null) {
    this.http = new Transport(baseUrl, token);
  }

  get baseUrl(): string {
    return this.http.baseUrl;
  }

  /** See `Transport.confirm`. */
  confirmWith(ask: (() => Promise<boolean>) | null): void {
    this.http.confirm = ask;
  }

  /**
   * Calls any endpoint by its declaration. For a part of the app fetched
   * when first wanted, such as GIF search (K21), so its calls stay out of the
   * first download rather than each being a method here.
   */
  call<E extends Endpoint>(endpoint: E, ...args: CallArgs<E>) {
    return this.http.json(endpoint, ...args);
  }

  /** As `call`, for an endpoint that answers with bytes. */
  callBytes<E extends Endpoint>(endpoint: E, ...args: CallArgs<E>) {
    return this.http.bytes(endpoint, ...args);
  }

  /** An address that downloads the file once, within a minute, by a browser's navigation. */
  async downloadUrl(fileId: ID): Promise<string> {
    const issued = await this.http.json(endpoints.fileDownloadToken, { params: { id: fileId } });
    return this.http.url(endpoints.file, {
      params: { id: fileId },
      query: { download: ticket(issued) },
    });
  }

  /** What a server says about itself; the join screen asks it before signing in. */
  serverInfo() {
    return this.call(endpoints.serverInfo);
  }

  rtcConfig() {
    return this.http.json(endpoints.rtcConfig);
  }

  updateFriend(userId: ID, action: "request" | "accept" | "remove") {
    const route = {
      request: endpoints.requestFriend,
      accept: endpoints.acceptFriend,
      remove: endpoints.removeFriend,
    }[action];
    return this.http.json(route, { params: { id: userId } });
  }

  register(body: RegisterBody) {
    return this.http.json(endpoints.register, { body });
  }

  /**
   * Signs in with a password. This client always says it can answer a second
   * step (E11); an account with two-step sign-in then gets a challenge in
   * place of a session.
   */
  login(body: { handle: string; password: string; knownDevice?: string }) {
    return this.http.json(endpoints.login, { body: { ...body, twoStep: true } });
  }

  /**
   * The second step of signing in (E11): the first step's challenge, and a
   * code from the authenticator app or one of the recovery codes.
   */
  signInSecondStep(body: { challenge: string } & ({ code: string } | { recoveryCode: string })) {
    return this.http.json(endpoints.signInSecondStep, { body });
  }

  /**
   * Signs in with the one-time code a way of signing in besides a password
   * came back with (P9), and the secret this client began it with.
   */
  redeemSignIn(path: string, body: { code: string; verifier: string }) {
    const route = endpoint({ ...extensionRoutes.redeemSignIn, path: serverPath(path) });
    return this.http.json(route, { body });
  }

  /** Whether the signed-in person has linked their account to a way of signing in (P9). */
  signInConnection(path: string) {
    return this.http.json(
      endpoint({ ...extensionRoutes.signInConnection, path: serverPath(path) }),
    );
  }

  /**
   * Where to link it: a path on this server, opened in a browser (P9); or,
   * where a code is mailed first (S3), where it went. `proof` sends it back.
   */
  connectSignIn(path: string, proof?: { attempt: string; code: string }) {
    const route = endpoint({ ...extensionRoutes.connectSignIn, path: serverPath(path) });
    return this.http.json(route, proof ? { body: proof } : undefined);
  }

  disconnectSignIn(path: string) {
    return this.http.json(
      endpoint({ ...extensionRoutes.disconnectSignIn, path: serverPath(path) }),
    );
  }

  /** Saves a panel's values where it says, as `{ [key]: value }`. */
  saveExtensionSettings(path: string, values: Record<string, string | boolean>) {
    const route = endpoint({ ...extensionRoutes.saveSettings, path: serverPath(path) });
    return this.http.json(route, { body: values });
  }

  /** Presses a settings panel's button, at the path it names (P10). */
  runSettingsAction(path: string) {
    return this.http.json(endpoint({ ...extensionRoutes.settingsAction, path: serverPath(path) }));
  }

  joinAsGuest(displayName: string) {
    return this.http.json(endpoints.joinAsGuest, { body: { displayName } });
  }

  logout() {
    return this.http.json(endpoints.logout);
  }

  changePassword(currentPassword: string, newPassword: string) {
    return this.http.json(endpoints.changePassword, { body: { currentPassword, newPassword } });
  }

  /** Opens a mailed link that confirms an address (G10). No sign-in needed. */
  confirmEmail(token: string) {
    return this.http.json(endpoints.confirmEmail, { body: { token } });
  }

  /** Asks for a link to set a new password (G10). The answer says nothing of who has an account. */
  forgotPassword(email: string) {
    return this.http.json(endpoints.forgotPassword, { body: { email } });
  }

  /** Sets a new password with a mailed link's token (G10). */
  resetPasswordWithLink(token: string, password: string) {
    return this.http.json(endpoints.resetPasswordWithLink, { body: { token, password } });
  }

  /** Whether a mailed link to set a new password still works, without using it (G10). */
  checkResetLink(token: string) {
    return this.http.json(endpoints.checkResetLink, { body: { token } });
  }

  /** Blocks someone for this account (E12); everyone it has blocked now. */
  blockUser(userId: ID) {
    return this.http.json(endpoints.blockUser, { params: { id: userId } });
  }

  unblockUser(userId: ID) {
    return this.http.json(endpoints.unblockUser, { params: { id: userId } });
  }

  setKeywords(keywords: string[]) {
    return this.http.json(endpoints.setKeywords, { body: { keywords } });
  }

  /** Reports a message to the workspace's admins (E12), with why and anything to add. */
  reportMessage(messageId: ID, reason: ReportReason, note = "") {
    return this.http.json(endpoints.reportMessage, {
      params: { id: messageId },
      body: { reason, ...(note.trim() ? { note: note.trim() } : {}) },
    });
  }

  /**
   * Renames the workspace, for its owner and admins. Everyone signed in hears
   * `workspace.renamed`.
   */
  renameWorkspace(name: string) {
    return this.http.json(endpoints.renameWorkspace, { body: { name } });
  }

  /**
   * Changes who may join, for the owner and admins. Leaving guests allowed signs
   * every guest out. Everyone signed in hears `workspace.accessPolicy`.
   */
  setAccessPolicy(accessPolicy: AccessPolicy) {
    return this.http.json(endpoints.setAccessPolicy, { body: { accessPolicy } });
  }

  /**
   * Turns link previews on or off for new messages, for the owner and admins
   * (E2). Everyone signed in hears `workspace.linkPreviews`.
   */
  setLinkPreviews(enabled: boolean) {
    return this.http.json(endpoints.setLinkPreviews, { body: { enabled } });
  }

  /** Takes a preview off the sender's own message, for good. */
  removeLinkPreview(id: ID) {
    return this.http.json(endpoints.removeLinkPreview, { params: { id } });
  }

  /**
   * Sets the workspace's icon, for the owner and admins: a PNG, JPEG or WebP
   * image of at most `WORKSPACE_ICON_MAX_BYTES`, sent as itself. Everyone
   * signed in hears `workspace.icon`.
   */
  setWorkspaceIcon(image: Blob) {
    return this.http.json(endpoints.setWorkspaceIcon, { body: image });
  }

  removeWorkspaceIcon() {
    return this.http.json(endpoints.removeWorkspaceIcon);
  }

  /**
   * The workspace's icon, which anyone may read, signed in or not. Asked for
   * by its version, so the browser keeps it until the version changes.
   * Rejects with `no_icon` when the workspace has none.
   */
  workspaceIcon(version: string, signal?: AbortSignal) {
    return this.http.bytes(endpoints.workspaceIcon, { query: { v: version } }, { signal });
  }

  me() {
    return this.http.json(endpoints.me);
  }

  updateMe(body: UpdateMeBody) {
    return this.http.json(endpoints.updateMe, { body });
  }

  myProfile() {
    return this.http.json(endpoints.myProfile);
  }

  phone(userId: ID) {
    return this.http.json(endpoints.phone, { params: { id: userId } });
  }

  /** Keeps this picture as this account's own (E9): the image itself, made small first. */
  setAvatar(image: Blob) {
    return this.http.json(endpoints.setAvatar, { body: image });
  }

  removeAvatar() {
    return this.http.json(endpoints.removeAvatar);
  }

  /**
   * Adds a custom emoji (J12): a PNG, GIF or WebP picture of at most
   * `CUSTOM_EMOJI_MAX_BYTES`, sent as itself. Everyone hears `emoji.added`.
   */
  addCustomEmoji(name: string, image: Blob) {
    return this.http.json(endpoints.addCustomEmoji, { query: { name }, body: image });
  }

  removeCustomEmoji(id: ID) {
    return this.http.json(endpoints.removeCustomEmoji, { params: { id } });
  }

  /** Makes a user group (J13), for admins. Everyone but guests hears `userGroup.saved`. */
  createUserGroup(body: CreateUserGroupBody) {
    return this.http.json(endpoints.createUserGroup, { body });
  }

  /** Renames a user group or replaces who is in it, for admins. */
  updateUserGroup(id: ID, body: UpdateUserGroupBody) {
    return this.http.json(endpoints.updateUserGroup, { params: { id }, body });
  }

  deleteUserGroup(id: ID) {
    return this.http.json(endpoints.deleteUserGroup, { params: { id } });
  }

  /**
   * Keeps what is named to the owner and admins, or opens it to everyone
   * (K23). Everyone signed in hears `workspace.permissions`.
   */
  setWorkspacePermissions(patch: Partial<WorkspacePermissions>) {
    return this.http.json(endpoints.setWorkspacePermissions, { body: patch });
  }

  setGettingStarted(done: boolean) {
    return this.http.json(endpoints.setGettingStarted, { body: { done } });
  }

  setEmojiAdding(adminsOnly: boolean) {
    return this.http.json(endpoints.setEmojiAdding, { body: { adminsOnly } });
  }

  /** A custom emoji's picture, by its id, which the browser may keep. */
  fetchCustomEmoji(id: ID) {
    return this.http.bytes(endpoints.customEmojiPicture, { params: { id } });
  }

  /**
   * Someone's picture, named by its version, which the browser may keep:
   * another picture has another version.
   */
  fetchAvatar(userId: ID, version: string) {
    return this.http.bytes(endpoints.avatar, { params: { id: userId }, query: { v: version } });
  }

  /** Every channel this account can see, with how many active people each room holds. */
  listChannels(signal?: AbortSignal) {
    return this.http.json(endpoints.listChannels, {}, { signal });
  }

  createChannel(body: CreateChannelBody) {
    return this.http.json(endpoints.createChannel, { body });
  }

  updateChannel(id: ID, body: UpdateChannelBody) {
    return this.http.json(endpoints.updateChannel, { params: { id }, body });
  }

  joinChannel(id: ID) {
    return this.http.json(endpoints.joinChannel, { params: { id } });
  }

  leaveChannel(id: ID) {
    return this.http.json(endpoints.leaveChannel, { params: { id } });
  }

  inviteMember(channelId: ID, userId: ID) {
    return this.http.json(endpoints.inviteMember, { params: { id: channelId }, body: { userId } });
  }

  channelMembers(id: ID) {
    return this.http.json(endpoints.channelMembers, { params: { id } });
  }

  setChannelManager(channelId: ID, userId: ID, manager: boolean) {
    return this.http.json(endpoints.setChannelManager, {
      params: { id: channelId, userId },
      body: { manager },
    });
  }

  removeChannelMember(channelId: ID, userId: ID) {
    return this.http.json(endpoints.removeChannelMember, { params: { id: channelId, userId } });
  }

  markRead(channelId: ID, seq: number, signal?: AbortSignal) {
    return this.http.json(
      endpoints.markRead,
      { params: { id: channelId }, body: { seq } },
      { signal },
    );
  }

  listMessages(
    channelId: ID,
    opts: { before?: ID; limit?: number; threadRootId?: ID; signal?: AbortSignal } = {},
  ) {
    const { signal, ...query } = opts;
    return this.http.json(endpoints.listMessages, { params: { id: channelId }, query }, { signal });
  }

  /** A window of messages centred on one, for jumping to it. */
  listMessagesAround(channelId: ID, messageId: ID, limit = 50, signal?: AbortSignal) {
    return this.http.json(
      endpoints.listMessagesAround,
      { params: { id: channelId, messageId }, query: { limit } },
      { signal },
    );
  }

  /**
   * A window centred on the first message after `seq`, where someone who had
   * read up to it takes up reading again. 404 when nothing was said since.
   */
  listMessagesSince(channelId: ID, seq: number, limit = 50, signal?: AbortSignal) {
    return this.http.json(
      endpoints.listMessagesSince,
      { params: { id: channelId, seq }, query: { limit } },
      { signal },
    );
  }

  listMessagesAfter(channelId: ID, afterId: ID, limit = 50, signal?: AbortSignal) {
    return this.http.json(
      endpoints.listMessagesAfter,
      { params: { id: channelId, messageId: afterId }, query: { limit } },
      { signal },
    );
  }

  threadHistory(
    channelId: ID,
    rootId: ID,
    opts: { before?: ID; after?: ID; around?: ID; limit?: number; signal?: AbortSignal } = {},
  ) {
    const { signal, ...query } = opts;
    return this.http.json(
      endpoints.threadHistory,
      { params: { id: channelId, rootId }, query },
      { signal },
    );
  }

  /** One message, for the card under a link to it; a 404 when it is gone or not readable. */
  getMessage(channelId: ID, messageId: ID, signal?: AbortSignal) {
    return this.http.json(
      endpoints.getMessage,
      { params: { id: channelId, messageId } },
      { signal },
    );
  }

  /**
   * A send carries a nonce, so one that waited too long for an answer can go
   * again without posting twice.
   */
  sendMessage(channelId: ID, body: SendMessageBody) {
    return this.http.json(endpoints.sendMessage, { params: { id: channelId }, body });
  }

  /** Refused as `message_changed` if the words are no longer `expectedText`. */
  editMessage(id: ID, text: string, expectedText: string) {
    return this.http.json(endpoints.editMessage, { params: { id }, body: { text, expectedText } });
  }

  deleteMessage(id: ID) {
    return this.http.json(endpoints.deleteMessage, { params: { id } });
  }

  addReaction(messageId: ID, emoji: string) {
    return this.http.json(endpoints.addReaction, { params: { id: messageId, emoji } });
  }

  removeReaction(messageId: ID, emoji: string) {
    return this.http.json(endpoints.removeReaction, { params: { id: messageId, emoji } });
  }

  /**
   * Uploads one file to a channel; attach the returned id to a message. A
   * voice message (`voiceFile`) goes with its length and waveform, ahead of
   * the bytes so the server reads them first.
   */
  uploadFile(
    channelId: ID,
    file: Blob,
    name: string,
    opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ) {
    const form = new FormData();
    const voice = voiceOf(file);
    if (voice) form.append("voice", JSON.stringify(voice));
    const description = descriptionOf(file);
    if (description) form.append("description", description);
    form.append("file", file, name);
    return this.http.upload(endpoints.uploadFile, { params: { id: channelId } }, form, opts);
  }

  /** Gives an uploaded picture, not yet sent, its smaller copy (O22). */
  uploadFilePreview(fileId: ID, preview: Blob) {
    const form = new FormData();
    form.append("file", preview, "preview");
    return this.http.upload(endpoints.uploadFilePreview, { params: { id: fileId } }, form);
  }

  /** A picture's smaller copy (O22), by the picture's id. */
  fetchFilePreview(fileId: ID, signal?: AbortSignal) {
    return this.http.bytes(endpoints.filePreview, { params: { id: fileId } }, { signal });
  }

  /** A link preview's picture, which the server fetched from the page (E2). */
  fetchPreviewImage(previewId: ID, signal?: AbortSignal) {
    return this.http.bytes(endpoints.previewImage, { params: { id: previewId } }, { signal });
  }

  fetchFile(fileId: ID, signal?: AbortSignal) {
    return this.http.bytes(endpoints.file, { params: { id: fileId } }, { signal });
  }

  scheduleMessage(channelId: ID, body: ScheduleMessageBody) {
    return this.http.json(endpoints.scheduleMessage, { params: { id: channelId }, body });
  }

  setChannelPrefs(channelId: ID, body: ChannelPrefsBody) {
    return this.http.json(endpoints.setChannelPrefs, { params: { id: channelId }, body });
  }

  setNotifyDefault(level: NotifyLevel) {
    return this.http.json(endpoints.setNotifyDefault, { body: { level } });
  }

  setNotifyEmail(on: boolean) {
    return this.http.json(endpoints.setNotifyEmail, { body: { on } });
  }

  setNotifySchedule(schedule: NotifySchedule | null) {
    return this.http.json(endpoints.setNotifySchedule, { body: { schedule } });
  }

  /** What waits in this workspace, for a device showing another one. */
  unreadSummary() {
    return this.http.json(endpoints.unreadSummary);
  }

  pinMessage(id: ID) {
    return this.http.json(endpoints.pinMessage, { params: { id } });
  }

  unpinMessage(id: ID) {
    return this.http.json(endpoints.unpinMessage, { params: { id } });
  }

  listPins(channelId: ID, signal?: AbortSignal, cursor?: string, limit = 30) {
    return this.http.json(
      endpoints.listPins,
      { params: { id: channelId }, query: { limit, cursor } },
      { signal },
    );
  }

  saveMessage(id: ID) {
    return this.http.json(endpoints.saveMessage, { params: { id } });
  }

  unsaveMessage(id: ID) {
    return this.http.json(endpoints.unsaveMessage, { params: { id } });
  }

  /** Adds a section at the end of this account's sidebar (E8). */
  createSidebarSection(name: string) {
    return this.http.json(endpoints.createSidebarSection, { body: { name } });
  }

  renameSidebarSection(id: ID, name: string) {
    return this.http.json(endpoints.renameSidebarSection, { params: { id }, body: { name } });
  }

  deleteSidebarSection(id: ID) {
    return this.http.json(endpoints.deleteSidebarSection, { params: { id } });
  }

  orderSidebarSections(ids: ID[]) {
    return this.http.json(endpoints.orderSidebarSections, { body: { ids } });
  }

  markUnread(channelId: ID, seq: number) {
    return this.http.json(endpoints.markUnread, { params: { id: channelId }, body: { seq } });
  }

  markThreadUnread(rootId: ID, seq: number) {
    return this.http.json(endpoints.markThreadUnread, { params: { id: rootId }, body: { seq } });
  }

  setThreadFollow(rootId: ID, following: boolean) {
    return this.http.json(endpoints.setThreadFollow, {
      params: { id: rootId },
      body: { following },
    });
  }

  setThreadMute(rootId: ID, muted: boolean) {
    return this.http.json(endpoints.setThreadMute, { params: { id: rootId }, body: { muted } });
  }

  setReminder(messageId: ID, at: number) {
    return this.http.json(endpoints.setReminder, { params: { id: messageId }, body: { at } });
  }

  cancelReminder(messageId: ID) {
    return this.http.json(endpoints.cancelReminder, { params: { id: messageId } });
  }

  /** Reads notes that someone removed this account from channels; says which were there. */
  readChannelRemovals(ids: ID[]) {
    return this.http.json(endpoints.readChannelRemovals, { body: { ids } });
  }

  /** Replaces this account's choices in a poll; none takes the vote back (E6). */
  votePoll(messageId: ID, choices: number[]) {
    return this.http.json(endpoints.votePoll, { params: { id: messageId }, body: { choices } });
  }

  closePoll(messageId: ID) {
    return this.http.json(endpoints.closePoll, { params: { id: messageId } });
  }

  listReminders(signal?: AbortSignal) {
    return this.http.json(endpoints.listReminders, {}, { signal });
  }

  markThreadRead(rootId: ID, seq: number) {
    return this.http.json(endpoints.markThreadRead, { params: { id: rootId }, body: { seq } });
  }

  listFollowedThreads(opts: { cursor?: string; unreadOnly?: boolean } = {}, signal?: AbortSignal) {
    return this.http.json(
      endpoints.listFollowedThreads,
      {
        query: {
          limit: 30,
          cursor: opts.cursor,
          ...(opts.unreadOnly ? { unreadOnly: "true" as const } : {}),
        },
      },
      { signal },
    );
  }

  /** The newest message in each direct conversation this account is in, for the list of direct messages. */
  latestDirectMessages(signal?: AbortSignal) {
    return this.http.json(endpoints.latestDirectMessages, {}, { signal });
  }

  // ---------- apps and integrations (admin only) ----------

  /** Posts to an incoming webhook's URL as any other tool would, so a test proves the URL works. */
  postToWebhook(url: string, payload: { text: string }): Promise<void> {
    return this.http.postToWebhook(endpoints.postToWebhook, url, payload);
  }

  /** Every command that can be typed here, built-ins included. */
  listCommands() {
    return this.http.json(endpoints.listCommands);
  }

  /** Presses a button an app put on a message. */
  runMessageAction(messageId: ID, actionId: string) {
    return this.http.json(endpoints.runMessageAction, {
      params: { id: messageId },
      body: { actionId },
    });
  }

  /**
   * Sends a filled-in modal; field errors come back keyed by block id. Once
   * accepted, `closedViewIds` names the forms that closed (E18b).
   */
  submitView(viewId: ID, values: Record<string, Record<string, string | string[]>>) {
    return this.http.json(endpoints.submitView, { params: { id: viewId }, body: { values } });
  }

  /** Closes a modal and any stacked on it, for the person's other devices. */
  closeView(viewId: ID) {
    return this.http.json(endpoints.closeView, { params: { id: viewId } });
  }

  /**
   * An address that downloads the ready copy once, within a minute: a
   * navigation, so the browser streams a copy of any size straight to disk.
   */
  async workspaceCopyUrl(id: string): Promise<string> {
    const issued = await this.http.json(endpoints.copyDownloadToken);
    return this.http.url(endpoints.copyFile, {
      params: { id },
      query: { download: ticket(issued) },
    });
  }

  /** A page of Activity's Reactions tab: others' reactions to this account's messages (K13). */
  reactionActivity(opts: { cursor?: string; signal?: AbortSignal } = {}) {
    return this.http.json(
      endpoints.reactionActivity,
      { query: { cursor: opts.cursor } },
      { signal: opts.signal },
    );
  }

  /** Marks the reactions to this account's messages seen up to `upTo`, or up to now. */
  seeReactions(upTo?: number) {
    return this.http.json(endpoints.seeReactions, { body: upTo === undefined ? {} : { upTo } });
  }

  activity(
    mode: "unread" | "mentions" | "threads",
    opts: { cursor?: ID; signal?: AbortSignal } = {},
  ) {
    return this.http.json(
      endpoints.activity,
      { query: { mode, cursor: opts.cursor } },
      { signal: opts.signal },
    );
  }

  search(
    q: string,
    limit = 30,
    opts: { cursor?: string; channelId?: ID; sort?: SearchSort; signal?: AbortSignal } = {},
  ) {
    // Dates in the query name days on the reader's calendar, not the server's.
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return this.http.json(
      endpoints.search,
      { query: { q, limit, cursor: opts.cursor, channelId: opts.channelId, sort: opts.sort, tz } },
      { signal: opts.signal },
    );
  }
}

/** Normalize whatever the user typed ("192.168.1.4:8543", "chat.foo.com", full URL) into a base URL. */
export function normalizeServerUrl(input: string, defaultPort = 8543): string {
  let s = input.trim();
  // A bare host means a workspace server on its usual port. An address written
  // out in full is taken as written, so http://chat.local is port 80 there as
  // it is everywhere else, and a link built on it leads back to it.
  const bare = !/^https?:\/\//i.test(s);
  // More than one colon and no brackets can only be an IPv6 address on its
  // own: a port after one has to follow brackets, or it would be read as the
  // address's last group. So it goes in brackets, on the usual port.
  if (bare && !s.startsWith("[") && (s.match(/:/g)?.length ?? 0) > 1) s = `[${s}]`;
  const url = new URL(bare ? `http://${s}` : s);
  if (bare && !url.port) url.port = String(defaultPort);
  return url.origin;
}
