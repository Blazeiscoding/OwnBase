import { bytes, endpoint, json, text, type EndpointSpec } from "./endpoint.js";
import type { SharedChannelLink } from "./sharedChannels.js";
import type { MessageRules } from "./contentRules.js";
import type {
  AccessPolicy,
  WorkspacePermissions,
  App,
  AuditEntry,
  Channel,
  ChannelPrefs,
  CustomEmoji,
  EmailAddressInfo,
  EventSubscription,
  FileMeta,
  FollowedThread,
  Friendship,
  ID,
  Invite,
  Message,
  NotifyLevel,
  ReactionActivity,
  ReminderItem,
  Reminder,
  ReportedMessage,
  ScheduledMessage,
  UserGroup,
  ServerInfo,
  SessionInfo,
  SettingsActionResult,
  SettingsPanel,
  SignInConnection,
  ConnectSignIn,
  SharedFile,
  SidebarSection,
  SlashCommand,
  StorageUsage,
  MyStorageUsage,
  ThreadFollow,
  User,
  Webhook,
  WelcomeMessage,
  WorkspaceCopy,
  WorkspaceStatus,
} from "./entities.js";
import type { Timeout } from "./moderation.js";
import type { GifPage, GifSettings, GifTestResult } from "./gifs.js";
import type { AiSettings, AiSummary, AiTestResult, AiTranslation } from "./ai.js";
import type { CallLogEntry } from "./huddle.js";
import type { ExperimentalSettings } from "./experimental.js";
import type { UnreadSummary } from "./rest.js";
import type { NotifySchedule } from "./notifySchedule.js";

export interface SignedIn {
  token: string;
  user: User;
  /** The password used was issued by someone else, and must be replaced first. */
  mustChangePassword?: boolean;
  /**
   * This device's id for the account (S3), after a sign-in with its password:
   * kept on the device and sent with its later sign-ins to the same handle.
   */
  knownDevice?: string;
}

/**
 * What a password gets: a session, or, for an account with two-step sign-in
 * (E11), the challenge its second step answers before `expiresAt`.
 */
export type LoginResult = SignedIn | { twoStep: { challenge: string; expiresAt: number } };

/** One entry in the composer's `/` hint list. */
export interface CommandHint {
  command: string;
  description: string;
  usageHint: string;
  /** Answered by the server itself rather than an installed app. */
  builtin: boolean;
}

/** An app with everything hanging off it, as the admin screen needs it. */
export interface AppDetail extends App {
  webhooks: Webhook[];
  commands: SlashCommand[];
  subscriptions: EventSubscription[];
  /** Whether it has an app-level token for Socket Mode; the token itself is shown once. */
  hasAppToken: boolean;
  /** Socket Mode connections it has open now. */
  sockets: number;
}

/** A way for calls to connect, as `RTCIceServer` takes it. */
export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * A ticket for `?download=`, spent on first use, or for `?media=`, used again
 * while a video plays; either is good until `expiresAt` at the latest.
 */
export interface DownloadTicket {
  token: string;
  expiresAt: number;
}

/** A window of a conversation's history, centred on one message. */
export interface MessageWindow {
  messages: Message[];
  hasMoreOlder: boolean;
  hasMoreNewer: boolean;
  seq: number;
}

/** A page of a thread: its root, and replies before, after or around one. */
export interface ThreadPage extends MessageWindow {
  root: Message;
}

/**
 * A filled-in form, as the app took it: field errors keyed by block id, or,
 * once accepted, the forms that closed (E18b).
 */
export type ViewSubmitted =
  | { ok: true; closedViewIds: ID[] }
  | { ok: false; errors: Record<string, string>; message?: string };

/**
 * Slack's answer shape, for the Web API methods apps call. A refusal still
 * has HTTP status 200, with `ok: false` and an `error` code.
 */
export interface SlackAnswer {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

/**
 * Every REST route the server answers, declared once: the server registers
 * each through `route()`, and the client's `Api` calls each by its name here.
 * Enterprise routes are declared the same way in ee/.
 */
export const endpoints = {
  // ---------- unauthenticated ----------

  /**
   * Whether the server is up and its database answers. `instanceId` is new
   * each time the server starts, so a host can tell its own server from
   * another one on the same port.
   */
  health: endpoint({
    method: "GET",
    path: "/api/health",
    access: "public",
    answer: json<{ status: "ok"; instanceId: string }>(),
  }),

  /**
   * The STUN and TURN servers calls connect through. A TURN relay the server
   * shares a secret with gets a password made for the caller, which runs out.
   */
  rtcConfig: endpoint({
    method: "GET",
    path: "/api/rtc-config",
    access: "guest",
    answer: json<{ iceServers: IceServer[] }>(),
    timeoutMs: 5000,
  }),

  /**
   * What this server is, before anyone signs in: its name, versions, who may
   * join, whether it still needs a claim code, and any other way to sign in.
   */
  serverInfo: endpoint({
    method: "GET",
    path: "/api/server-info",
    access: "public",
    answer: json<ServerInfo>(),
    timeoutMs: 4000,
  }),

  /**
   * The workspace's icon, for anyone: the Join screen shows it beside the
   * workspace's name before anyone signs in. Its type is the one its bytes
   * were checked to be. Asked for by its current version, the answer never
   * changes, since another picture has another version, so it is kept for a
   * year; asked for otherwise, it is checked again each time.
   */
  workspaceIcon: endpoint({
    method: "GET",
    path: "/api/workspace/icon",
    access: "public",
    query: "workspaceIconQuery",
    answer: bytes,
    timeoutMs: 20000,
  }),

  /**
   * Creates an account with a password and signs it in. The first account
   * owns the workspace, and needs the claim code unless it is made on the
   * host's own machine. After that, an invite-only workspace needs an invite
   * code.
   */
  register: endpoint({
    method: "POST",
    path: "/api/auth/register",
    access: "public",
    body: "registerBody",
    answer: json<SignedIn>(),
    status: 201,
    timeoutMs: 20000,
  }),

  /**
   * Joining with a display name alone, where the host allows guests. The
   * policy is read inside the same write that creates the guest, so a page
   * that still says guests are welcome cannot let one in after the host said
   * no. Rationed by address like any sign-in, and bounded in number.
   */
  joinAsGuest: endpoint({
    method: "POST",
    path: "/api/auth/guest",
    access: "public",
    body: "guestJoinBody",
    answer: json<SignedIn>(),
    status: 201,
  }),

  /**
   * A guest keeping who they are as an account: same id, so their messages
   * and rooms stay theirs. Only while accounts can be created without an
   * invite, and a new session replaces every guest one.
   */
  createAccountFromGuest: endpoint({
    method: "POST",
    path: "/api/auth/guest/account",
    access: "guest",
    body: "guestAccountBody",
    answer: json<SignedIn>(),
    timeoutMs: 20000,
  }),

  /**
   * Signs in with a handle and password. An account with two-step sign-in
   * gets a challenge instead of a session, which `two-step` answers.
   */
  login: endpoint({
    method: "POST",
    path: "/api/auth/login",
    access: "public",
    body: "loginBody",
    answer: json<LoginResult>(),
    timeoutMs: 20000,
  }),

  /**
   * The second step of signing in (E11): a code from the authenticator app,
   * each step's once, or a recovery code, each once. A few wrong ones send
   * the person back to their password.
   */
  signInSecondStep: endpoint({
    method: "POST",
    path: "/api/auth/two-step",
    access: "public",
    body: "twoStepSignInBody",
    answer: json<SignedIn & { recoveryCodesLeft: number }>(),
  }),

  /** Signs out the session the request carries, and closes its live connection. */
  logout: endpoint({
    method: "POST",
    path: "/api/auth/logout",
    access: "public",
    answer: json<{ ok: true }>(),
  }),

  /**
   * Changing a password proves you know the current one, then signs out
   * everywhere else. A password is usually changed because someone else might
   * know it; leaving their sessions running would defeat the whole exercise.
   */
  changePassword: endpoint({
    method: "POST",
    path: "/api/auth/password",
    access: "member",
    whileLocked: true,
    body: "changePasswordBody",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /**
   * Shows that whoever holds this session knows the account's password, for
   * the changes that ask (`confirm`): the session may make them for the next
   * ten minutes, as it may after signing in. Where single sign-on is required,
   * only the owner has a password to give; everyone else signs in again.
   */
  confirmPassword: endpoint({
    method: "POST",
    path: "/api/auth/confirm",
    access: "admin",
    confirm: false,
    body: "confirmPasswordBody",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /** Whether two-step sign-in is on, and how many recovery codes are left (E11). */
  twoStep: endpoint({
    method: "GET",
    path: "/api/me/two-step",
    access: "member",
    answer: json<{ enabled: boolean; recoveryCodesLeft: number }>(),
  }),

  /** Starts setting two-step sign-in up: a new key and what an app scans for it (E11). */
  startTwoStep: endpoint({
    method: "POST",
    path: "/api/me/two-step",
    access: "member",
    body: "twoStepPasswordBody",
    answer: json<{ secret: string; uri: string }>(),
    timeoutMs: 20000,
  }),

  /**
   * Turns two-step sign-in on once a code from the new key is right (E11),
   * and gives the recovery codes, which are never shown again. Other devices
   * stay signed in; it is asked for at each sign-in from now on.
   */
  enableTwoStep: endpoint({
    method: "POST",
    path: "/api/me/two-step/enable",
    access: "member",
    body: "twoStepCodeBody",
    answer: json<{ recoveryCodes: string[] }>(),
  }),

  /** A new set of recovery codes in place of the old (E11), shown once. */
  newRecoveryCodes: endpoint({
    method: "POST",
    path: "/api/me/two-step/recovery-codes",
    access: "member",
    body: "twoStepPasswordBody",
    answer: json<{ recoveryCodes: string[] }>(),
    timeoutMs: 20000,
  }),

  /** Turns two-step sign-in off (E11). */
  disableTwoStep: endpoint({
    method: "POST",
    path: "/api/me/two-step/disable",
    access: "member",
    body: "twoStepPasswordBody",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /** This account's email address (G10): the confirmed one, and one waiting to be. */
  emailAddress: endpoint({
    method: "GET",
    path: "/api/me/email",
    access: "member",
    answer: json<EmailAddressInfo>(),
  }),

  /**
   * Sends a link to confirm an address for this account (G10), which counts
   * once the link is opened. The answer is the same whether or not another
   * account here uses the address, so it cannot be used to find out.
   */
  setEmailAddress: endpoint({
    method: "POST",
    path: "/api/me/email",
    access: "member",
    body: "setEmailBody",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /**
   * Mails a new link to the address this account is waiting to confirm
   * (G10). The password was asked when the address was chosen, so it is not
   * asked again. Refused with `email_not_pending` when nothing is waiting.
   */
  resendEmailLink: endpoint({
    method: "POST",
    path: "/api/me/email/resend",
    access: "member",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /** Removes this account's email address, and any link waiting to confirm one (G10). */
  removeEmailAddress: endpoint({
    method: "DELETE",
    path: "/api/me/email",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** Opens a link that confirms an address (G10). Each link works once. */
  confirmEmail: endpoint({
    method: "POST",
    path: "/api/auth/email/confirm",
    access: "public",
    body: "emailLinkBody",
    answer: json<{ email: string }>(),
  }),

  /**
   * Emails a link to set a new password to the account that uses this
   * address (G10). The answer is the same, and as quick, for an address no
   * account uses, so it cannot be used to find out who has an account.
   */
  forgotPassword: endpoint({
    method: "POST",
    path: "/api/auth/password/forgot",
    access: "public",
    body: "forgotPasswordBody",
    answer: json<{ ok: true }>(),
  }),

  /**
   * Sets a new password with the token from the emailed link (G10), which
   * works once for 30 minutes. Every session of the account ends, and the
   * next sign-in still asks for two-step sign-in's code.
   */
  resetPasswordWithLink: endpoint({
    method: "POST",
    path: "/api/auth/password/reset",
    access: "public",
    body: "resetPasswordBody",
    answer: json<{ handle: string }>(),
    timeoutMs: 20000,
  }),

  /**
   * Whether a mailed link to set a new password still works (G10), asked when
   * its page opens, without using it up. Refused with `email_link_gone` when
   * it was used, is too old, or its account can no longer use it.
   */
  checkResetLink: endpoint({
    method: "POST",
    path: "/api/auth/password/reset/check",
    access: "public",
    body: "emailLinkBody",
    answer: json<{ ok: true }>(),
  }),

  /** Everywhere this account is signed in, so its owner can see and end them. */
  listSessions: endpoint({
    method: "GET",
    path: "/api/auth/sessions",
    access: "member",
    answer: json<{ sessions: SessionInfo[] }>(),
  }),

  /** Signs out one of this account's devices, by the id `sessions` lists. */
  revokeSession: endpoint({
    method: "DELETE",
    path: "/api/auth/sessions/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** "Sign out my other devices" — the one asking stays signed in. */
  revokeOtherSessions: endpoint({
    method: "DELETE",
    path: "/api/auth/sessions",
    access: "member",
    answer: json<{ revoked: number }>(),
  }),

  // ---------- me / users ----------

  /** The signed-in account. */
  me: endpoint({ method: "GET", path: "/api/me", access: "guest", answer: json<{ user: User }>() }),

  /**
   * Changes the signed-in account's display name, status, Do Not Disturb,
   * away, time zone and profile. Everyone's devices hear of the change, but
   * not of the phone number, which members ask for (`phone`).
   */
  updateMe: endpoint({
    method: "PATCH",
    path: "/api/me",
    access: "guest",
    body: "updateMeBody",
    answer: json<{ user: User }>(),
  }),

  /**
   * The signed-in account's phone number, and whether titles come from the
   * identity provider (K27). Only the owner and admins then change a title here.
   */
  myProfile: endpoint({
    method: "GET",
    path: "/api/me/profile",
    access: "guest",
    answer: json<{ phone: string; titleFromProvider: boolean }>(),
  }),

  /** Someone's phone number (K27), "" when they gave none. Members only: guests never see one. */
  phone: endpoint({
    method: "GET",
    path: "/api/users/:id/phone",
    access: "member",
    answer: json<{ phone: string }>(),
  }),

  /**
   * Someone's profile picture, for whoever is signed in (E9). A request
   * naming its version may keep it for good: another picture has another.
   */
  avatar: endpoint({
    method: "GET",
    path: "/api/users/:id/avatar",
    access: "guest",
    query: "avatarQuery",
    answer: bytes,
    timeoutMs: 30000,
  }),

  /** Removes this account's profile picture; its initials show again. */
  removeAvatar: endpoint({
    method: "DELETE",
    path: "/api/me/avatar",
    access: "member",
    answer: json<{ user: User }>(),
  }),

  /** Everyone with an account here, people and bots, by handle. */
  listUsers: endpoint({
    method: "GET",
    path: "/api/users",
    access: "guest",
    answer: json<{ users: User[] }>(),
  }),

  /** This account's friends and friend requests, sent and received, newest first. */
  friends: endpoint({
    method: "GET",
    path: "/api/friends",
    access: "guest",
    answer: json<{ friends: Friendship[] }>(),
  }),

  /** Sends someone a friend request. Bots and guests cannot be asked. */
  requestFriend: endpoint({
    method: "POST",
    path: "/api/friends/:id",
    access: "member",
    answer: json<{ friends: Friendship[] }>(),
  }),

  /** Accepts the friend request this person sent. */
  acceptFriend: endpoint({
    method: "PUT",
    path: "/api/friends/:id",
    access: "member",
    answer: json<{ friends: Friendship[] }>(),
  }),

  /** Ends a friendship with this person, or a request either of you sent. */
  removeFriend: endpoint({
    method: "DELETE",
    path: "/api/friends/:id",
    access: "member",
    answer: json<{ friends: Friendship[] }>(),
  }),

  /**
   * Blocks someone for this account (E12): it hears nothing from them, and
   * they are told nothing. Blocking also ends a friendship or a request between
   * the two, as it does elsewhere; that alone reaches them, as an unfriending.
   */
  blockUser: endpoint({
    method: "PUT",
    path: "/api/me/blocks/:id",
    access: "guest",
    answer: json<{ blocked: ID[] }>(),
  }),

  /** Unblocks someone for this account (E12). */
  unblockUser: endpoint({
    method: "DELETE",
    path: "/api/me/blocks/:id",
    access: "guest",
    answer: json<{ blocked: ID[] }>(),
  }),

  /**
   * Every public channel, and the private channels and direct conversations
   * the caller is in, with how many members each room has.
   */
  listChannels: endpoint({
    method: "GET",
    path: "/api/channels",
    access: "guest",
    answer: json<{ channels: Channel[]; memberCounts: Record<ID, number> }>(),
  }),

  /**
   * Makes a channel or a direct conversation. A public channel takes in
   * everyone, a private one the people named. Asking for a direct
   * conversation that already exists with the same people returns it.
   */
  createChannel: endpoint({
    method: "POST",
    path: "/api/channels",
    access: "member",
    body: "createChannelBody",
    answer: json<{ channel: Channel }>(),
    status: 201,
  }),

  /**
   * Renames a channel, or changes its topic, description or archived state,
   * for those who manage it.
   */
  updateChannel: endpoint({
    method: "PATCH",
    path: "/api/channels/:id",
    access: "member",
    body: "updateChannelBody",
    answer: json<{ channel: Channel }>(),
  }),

  /** Joins a public channel that is not archived. */
  joinChannel: endpoint({
    method: "POST",
    path: "/api/channels/:id/join",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /** Leaves a channel or a group conversation. A two-person conversation cannot be left. */
  leaveChannel: endpoint({
    method: "POST",
    path: "/api/channels/:id/leave",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /** Adds someone to a channel. Members may, and admins even from outside it. */
  inviteMember: endpoint({
    method: "POST",
    path: "/api/channels/:id/invite-member",
    access: "member",
    body: "inviteMemberBody",
    answer: json<{ ok: true }>(),
  }),

  /**
   * Takes someone out of a channel, for those who manage it. They get a note
   * in Activity, and a public channel stays open for them to join again.
   */
  removeChannelMember: endpoint({
    method: "DELETE",
    path: "/api/channels/:id/members/:userId",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** Makes a member of a channel one of its managers, or stops them being one. */
  setChannelManager: endpoint({
    method: "PATCH",
    path: "/api/channels/:id/managers/:userId",
    access: "member",
    body: "channelManagerBody",
    answer: json<{ channel: Channel }>(),
  }),

  /** The ids of everyone in a conversation the caller can read. */
  channelMembers: endpoint({
    method: "GET",
    path: "/api/channels/:id/members",
    access: "guest",
    answer: json<{ memberIds: ID[] }>(),
  }),

  /** Marks a conversation read up to `seq`, on every device of this account. */
  markRead: endpoint({
    method: "POST",
    path: "/api/channels/:id/read",
    access: "guest",
    body: "markReadBody",
    answer: json<{ ok: true; seq: number }>(),
  }),

  /** Marks a conversation unread from the message at `seq` onwards. */
  markUnread: endpoint({
    method: "POST",
    path: "/api/channels/:id/unread",
    access: "guest",
    body: "markUnreadBody",
    answer: json<{ ok: true; seq: number }>(),
  }),

  // ---------- messages ----------

  /**
   * A page of a thread: its first message, and replies before, after or
   * around one of them, or the newest when no cursor is given.
   */
  threadHistory: endpoint({
    method: "GET",
    path: "/api/channels/:id/threads/:rootId",
    access: "guest",
    query: "threadHistoryQuery",
    answer: json<ThreadPage>(),
  }),

  /**
   * A conversation's messages, newest first, older than `before` when given.
   * With `threadRootId`, that thread's replies instead.
   */
  listMessages: endpoint({
    method: "GET",
    path: "/api/channels/:id/messages",
    access: "guest",
    query: "messageHistoryQuery",
    answer: json<{ messages: Message[]; readThroughSeq: number; seq: number }>(),
  }),

  /**
   * A window of history centred on one message, for a search hit, a pin or a
   * link. For a reply, the window is centred on its thread's first message.
   */
  listMessagesAround: endpoint({
    method: "GET",
    path: "/api/channels/:id/messages/around/:messageId",
    access: "guest",
    query: "messageHistoryQuery",
    answer: json<MessageWindow & { threadRootId: ID | null }>(),
  }),

  // A window of history centred on the first message after `seq`, where
  // someone who had read up to it takes up reading again. A conversation with
  // more unread than one page opens there, at its New line, not at the newest.
  // Their own messages are skipped: 404 when nobody else has written since.
  listMessagesSince: endpoint({
    method: "GET",
    path: "/api/channels/:id/messages/since/:seq",
    access: "guest",
    query: "messageHistoryQuery",
    answer: json<MessageWindow & { targetId: ID }>(),
  }),

  // One message, for the card under a link to it. Asked by each reader, so a
  // message in a private conversation shows only to the people in it.
  getMessage: endpoint({
    method: "GET",
    path: "/api/channels/:id/messages/:messageId",
    access: "guest",
    answer: json<{ message: Message }>(),
  }),

  /** The messages after one, newest first, for scrolling back down towards the latest. */
  listMessagesAfter: endpoint({
    method: "GET",
    path: "/api/channels/:id/messages/after/:messageId",
    access: "guest",
    query: "messageHistoryQuery",
    answer: json<{ messages: Message[]; seq: number }>(),
  }),

  /**
   * Posts a message, a thread reply, a forward or a poll, with any files
   * already uploaded. Sending the same `nonce` again returns the first
   * message instead of a second one.
   */
  sendMessage: endpoint({
    method: "POST",
    path: "/api/channels/:id/messages",
    access: "guest",
    body: "sendMessageBody",
    answer: json<{ message: Message }>(),
    status: 201,
    timeoutMs: 30000,
  }),

  /**
   * Changes the words of the caller's own message. `expectedText` is what
   * they started from, so an edit made meanwhile elsewhere is not overwritten.
   * Polls and call notes cannot be changed.
   */
  editMessage: endpoint({
    method: "PATCH",
    path: "/api/messages/:id",
    access: "guest",
    body: "editMessageBody",
    answer: json<{ message: Message }>(),
  }),

  /**
   * Deletes a message and its files, the caller's own or, for an admin,
   * anyone's. Deleting a thread's first message deletes its replies too.
   */
  deleteMessage: endpoint({
    method: "DELETE",
    path: "/api/messages/:id",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /**
   * Reports a message to the workspace's admins (E12), by anyone who can read
   * it but its author. Reporting it again while the first report is open
   * changes nothing, and its author is told nothing.
   */
  reportMessage: endpoint({
    method: "POST",
    path: "/api/messages/:id/report",
    access: "guest",
    body: "reportMessageBody",
    answer: json<{ ok: true }>(),
  }),

  // ---------- link previews ----------

  /**
   * A preview's picture, for whoever can read its message. The server fetched
   * it and checked its first bytes; it is sent as the type those bytes say,
   * never sniffed again by the browser, and kept by nothing on the way.
   */
  previewImage: endpoint({
    method: "GET",
    path: "/api/link-previews/:id/image",
    access: "member",
    answer: bytes,
    timeoutMs: 300000,
  }),

  /** The sender takes a preview off their message; an edit keeping the link leaves it off. */
  removeLinkPreview: endpoint({
    method: "DELETE",
    path: "/api/link-previews/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  // ---------- GIFs ----------

  /**
   * GIFs for words (K21) from a Tenor-compatible service, or with no words
   * what it says is popular now, searched by the server with a key no client
   * sees, and kept ten minutes. GIPHY and KLIPY are searched by each device
   * instead, as their terms ask.
   */
  searchGifs: endpoint({
    method: "GET",
    path: "/api/gifs",
    access: "member",
    query: "gifSearchQuery",
    answer: json<GifPage>(),
  }),

  /**
   * The key members' apps search GIPHY or KLIPY with (K21), whose terms ask
   * that each device call them. A Tenor-compatible service's key is never
   * given out: the server searches it.
   */
  gifKey: endpoint({
    method: "GET",
    path: "/api/gifs/key",
    access: "member",
    answer: json<{ key: string }>(),
  }),

  /**
   * A picture from a search result, fetched by the server from the service's
   * own servers and no others, so the service never sees the reader (K21).
   */
  gifMedia: endpoint({
    method: "GET",
    path: "/api/gifs/media",
    access: "member",
    query: "gifMediaQuery",
    answer: bytes,
  }),

  /** A sent GIF from a Tenor-compatible service, through the server, for whoever can read its message (K21). */
  messageGif: endpoint({
    method: "GET",
    path: "/api/messages/:id/gif",
    access: "guest",
    answer: bytes,
    timeoutMs: 60000,
  }),

  // ---------- files ----------

  /**
   * How much room the whole workspace's uploads take and have left, and the
   * largest file the server takes, for the owner and admins (F13).
   */
  storageUsage: endpoint({
    method: "GET",
    path: "/api/storage",
    access: "admin",
    answer: json<StorageUsage>(),
  }),

  /**
   * The asker's own uploads (F13): how many and how large, their five
   * largest in conversations they can still read, the largest file the server
   * takes, and whether the workspace is running out of room, without its numbers.
   */
  myStorageUsage: endpoint({
    method: "GET",
    path: "/api/me/storage",
    access: "member",
    answer: json<MyStorageUsage>(),
  }),

  /**
   * Uploads one file to a conversation, for a message sent there to attach by
   * its id. Refused when the workspace has no room left for it.
   */
  uploadFile: endpoint({
    method: "POST",
    path: "/api/channels/:id/files",
    access: "member",
    body: "file",
    answer: json<{ file: FileMeta }>(),
    status: 201,
    timeoutMs: 300000,
  }),

  /**
   * The file browser's page (E7): files shared in conversations the asker can
   * read, newest first, by kind, sharer, conversation and words in the name.
   */
  listSharedFiles: endpoint({
    method: "GET",
    path: "/api/files",
    access: "guest",
    query: "sharedFilesQuery",
    answer: json<{ files: SharedFile[]; nextCursor: string | null }>(),
  }),

  /**
   * A one-time ticket for downloading a file by a plain link, which cannot
   * carry the session header. The link is `GET /api/files/:id?download=<ticket>`.
   */
  fileDownloadToken: endpoint({
    method: "POST",
    path: "/api/files/:id/download-token",
    access: "guest",
    answer: json<DownloadTicket>(),
  }),

  /**
   * A media ticket for playing a video in place (`INLINE_VIDEO_TYPES`) by its
   * address, `GET /api/files/:id?media=<ticket>`. It stays good for many range
   * requests, for that file and the session that asked, while it is used.
   */
  fileMediaToken: endpoint({
    method: "POST",
    path: "/api/files/:id/media-token",
    access: "guest",
    answer: json<DownloadTicket>(),
  }),

  /**
   * A file's bytes, for whoever can read its conversation. With the session
   * header it opens in place; with `?download=<ticket>` it saves under its name;
   * with `?media=<ticket>` a video plays. One range of bytes may be asked for.
   */
  file: endpoint({
    method: "GET",
    path: "/api/files/:id",
    access: "guest",
    ticket: true,
    mediaTicket: true,
    query: "fileQuery",
    answer: bytes,
    timeoutMs: 300000,
  }),

  /**
   * Gives one of the asker's own pictures, uploaded and not yet sent, its
   * smaller copy (O22): a JPEG, PNG or WebP of at most 760 by 600 and 512 KiB,
   * which the sending device made. A picture has one at most.
   */
  uploadFilePreview: endpoint({
    method: "POST",
    path: "/api/files/:id/preview",
    access: "member",
    body: "file",
    answer: json<{ file: FileMeta }>(),
    status: 201,
    timeoutMs: 120000,
  }),

  /**
   * Takes back one of the asker's own uploads that is in no message, sent or
   * scheduled, and its smaller copy with it. Any other file answers 404.
   */
  removeUpload: endpoint({
    method: "DELETE",
    path: "/api/files/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /**
   * A picture's smaller copy (O22), by the picture's own id, for whoever can
   * read the picture: it goes with the picture and is never shown without it.
   */
  filePreview: endpoint({
    method: "GET",
    path: "/api/files/:id/preview",
    access: "guest",
    answer: bytes,
    timeoutMs: 120000,
  }),

  // ---------- reactions ----------

  /** Adds the caller's reaction to a message. Adding one they already made changes nothing. */
  addReaction: endpoint({
    method: "PUT",
    path: "/api/messages/:id/reactions/:emoji",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /** Takes the caller's reaction off a message. */
  removeReaction: endpoint({
    method: "DELETE",
    path: "/api/messages/:id/reactions/:emoji",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  // ---------- custom emoji (J12) ----------

  /** The workspace's own emoji, by name. */
  customEmoji: endpoint({
    method: "GET",
    path: "/api/emoji",
    access: "guest",
    answer: json<{ emoji: CustomEmoji[] }>(),
  }),

  /**
   * Adds a custom emoji under `?name=`, sent whole as the picture itself: a
   * PNG, GIF or WebP of at most 256 KB and 256 pixels a side. Any member may,
   * unless the workspace keeps adding to its owner and admins.
   */
  addCustomEmoji: endpoint({
    method: "POST",
    path: "/api/emoji",
    access: "member",
    query: "addCustomEmojiQuery",
    body: "image",
    answer: json<{ emoji: CustomEmoji }>(),
    status: 201,
    timeoutMs: 30000,
  }),

  /**
   * Removes a custom emoji, for whoever added it and for admins. Messages and
   * reactions that use it keep their `:name:`, which then shows as text.
   */
  removeCustomEmoji: endpoint({
    method: "DELETE",
    path: "/api/emoji/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** A custom emoji's picture. Its address names one picture for good, so it may be kept. */
  customEmojiPicture: endpoint({
    method: "GET",
    path: "/api/emoji/:id/picture",
    access: "guest",
    answer: bytes,
    timeoutMs: 30000,
  }),

  // ---------- user groups (J13) ----------

  /**
   * Makes a user group: a handle such as `design` that no person or other
   * group has, a name, and the people in it. Mentioning it names each of them
   * who is in the conversation.
   */
  createUserGroup: endpoint({
    method: "POST",
    path: "/api/admin/groups",
    access: "admin",
    confirm: false,
    body: "createUserGroupBody",
    answer: json<{ group: UserGroup }>(),
    status: 201,
  }),

  /**
   * Renames a user group, changes its description, or replaces who is in it.
   * Messages sent before keep whom they notified.
   */
  updateUserGroup: endpoint({
    method: "PATCH",
    path: "/api/admin/groups/:id",
    access: "admin",
    confirm: false,
    body: "updateUserGroupBody",
    answer: json<{ group: UserGroup }>(),
  }),

  /** Deletes a user group. Messages that mention it show the name they were sent with. */
  deleteUserGroup: endpoint({
    method: "DELETE",
    path: "/api/admin/groups/:id",
    access: "admin",
    confirm: false,
    answer: json<{ ok: true }>(),
  }),

  // ---------- shared channels (K32) ----------

  /** Every channel this workspace shares or has shared, with where each stands. */
  listSharedChannels: endpoint({
    method: "GET",
    path: "/api/admin/shared-channels",
    access: "admin",
    answer: json<{ links: SharedChannelLink[] }>(),
  }),

  /**
   * A share code for a public or private channel, for an owner or admin of
   * another workspace to paste. It works once, for seven days; asking again
   * for the same channel replaces a code nobody used. Needs this server's
   * public address, which the other server reaches it on.
   */
  shareChannel: endpoint({
    method: "POST",
    path: "/api/admin/shared-channels",
    access: "admin",
    confirm: true,
    body: "shareChannelBody",
    answer: json<{ link: SharedChannelLink; code: string }>(),
    status: 201,
  }),

  /**
   * Uses another workspace's share code: this server asks that one to share
   * the channel, and makes this side's copy under the name given, with the
   * caller as its first member. Needs this server's public address too.
   */
  acceptSharedChannel: endpoint({
    method: "POST",
    path: "/api/admin/shared-channels/accept",
    access: "admin",
    confirm: true,
    body: "acceptSharedChannelBody",
    answer: json<{ link: SharedChannelLink; channel: Channel }>(),
    status: 201,
    timeoutMs: 30_000,
  }),

  /**
   * Stops sharing a channel, or withdraws a code nobody used. Both sides keep
   * the messages they have, and the channel goes on as an ordinary one.
   */
  stopSharedChannel: endpoint({
    method: "DELETE",
    path: "/api/admin/shared-channels/:id",
    access: "admin",
    confirm: false,
    answer: json<{ link: SharedChannelLink }>(),
    timeoutMs: 20_000,
  }),

  /**
   * Another OwnBase server using a share code from this one. Not signed: the
   * code's token stands in, and the body brings the secret the two will sign
   * with. This server checks the caller's address answers for that secret
   * before it shares anything.
   */
  federationAccept: endpoint({
    method: "POST",
    path: "/api/federation/v1/accept",
    access: "public",
    body: "signed",
    answer: json<unknown>(),
    timeoutMs: 30_000,
  }),

  /** Another OwnBase server checking that this one asked to share a channel with it. Signed. */
  federationVerify: endpoint({
    method: "POST",
    path: "/api/federation/v1/links/:id/verify",
    access: "public",
    body: "signed",
    answer: json<unknown>(),
  }),

  /** Changes another OwnBase server made in a channel shared with this one, in order. Signed. */
  federationEvents: endpoint({
    method: "POST",
    path: "/api/federation/v1/links/:id/events",
    access: "public",
    body: "signed",
    answer: json<unknown>(),
    timeoutMs: 30_000,
  }),

  /** Another OwnBase server stopping a shared channel. Signed. */
  federationEnd: endpoint({
    method: "POST",
    path: "/api/federation/v1/links/:id/end",
    access: "public",
    body: "signed",
    answer: json<unknown>(),
  }),

  /** A file on a message in a shared channel, for the other server's copy. Signed. */
  federationFile: endpoint({
    method: "GET",
    path: "/api/federation/v1/links/:id/files/:fileId",
    access: "public",
    answer: bytes,
    timeoutMs: 60_000,
  }),

  /** The profile picture of someone in a shared channel, for the other server's copy. Signed. */
  federationAvatar: endpoint({
    method: "GET",
    path: "/api/federation/v1/links/:id/people/:userId/avatar",
    access: "public",
    answer: bytes,
  }),

  // ---------- polls (E6) ----------

  /**
   * A voter's choices, replacing any before; none takes the vote back. Readers
   * are told the new count by a `message.updated` that says `pollOnly`, and the
   * voter's own devices what they chose, which an anonymous poll says to nobody.
   */
  votePoll: endpoint({
    method: "PUT",
    path: "/api/messages/:id/poll/votes",
    access: "guest",
    body: "pollVotesBody",
    answer: json<{ message: Message; choices: number[] }>(),
  }),

  /** Its author closes a poll for good: the votes stand and nobody can change them. */
  closePoll: endpoint({
    method: "POST",
    path: "/api/messages/:id/poll/close",
    access: "member",
    answer: json<{ message: Message }>(),
  }),

  /**
   * For the owner and admins: whether the server is keeping up, from counts,
   * sizes and times alone. Nothing from a conversation, an app's delivery
   * error or a credential is in it.
   */
  workspaceStatus: endpoint({
    method: "GET",
    path: "/api/admin/status",
    access: "admin",
    answer: json<WorkspaceStatus>(),
  }),

  /** The owner's downloadable copy of the workspace: being made, ready, failed, or none. */
  workspaceCopy: endpoint({
    method: "GET",
    path: "/api/admin/copy",
    access: "owner",
    answer: json<{ copy: WorkspaceCopy | null }>(),
  }),

  /**
   * Starts making a copy of the whole workspace for the owner to download,
   * after checking the server has the disk space for it. A copy already
   * being made is returned instead of a second one.
   */
  makeWorkspaceCopy: endpoint({
    method: "POST",
    path: "/api/admin/copy",
    access: "owner",
    confirm: true,
    answer: json<{ copy: WorkspaceCopy }>(),
  }),

  /** A one-time ticket for downloading the ready copy by a plain link. */
  copyDownloadToken: endpoint({
    method: "POST",
    path: "/api/admin/copy/download-token",
    access: "owner",
    confirm: true,
    answer: json<DownloadTicket>(),
  }),

  /**
   * The copy as one zip. A ticket stands in for the header a download in the
   * browser cannot carry, and whoever spends it must still be the owner,
   * signed in with the session that asked for it.
   */
  copyFile: endpoint({
    method: "GET",
    path: "/api/admin/copy/:id",
    access: "owner",
    confirm: true,
    ticket: true,
    query: "downloadQuery",
    answer: bytes,
    timeoutMs: 300000,
  }),

  /**
   * For the owner and admins: what happened in huddles lately (see
   * `CallLog`), in the conversations they can see themselves. Memory only.
   */
  callLog: endpoint({
    method: "GET",
    path: "/api/admin/calls",
    access: "admin",
    answer: json<{ entries: CallLogEntry[] }>(),
  }),

  /**
   * Makes an app with its own bot user. The answer holds its `xoxb-` bot
   * token, which is shown this once, and the signing secret.
   */
  createApp: endpoint({
    method: "POST",
    path: "/api/apps",
    access: "admin",
    confirm: true,
    body: "createAppBody",
    answer: json<{ app: App; botUser: User; token: string; signingSecret: string }>(),
    status: 201,
  }),

  /**
   * Every app, newest first, with its webhooks, commands and event
   * subscriptions. Not its signing secret: `revealSigningSecret` asks for it,
   * with the password given again (S3).
   */
  listApps: endpoint({
    method: "GET",
    path: "/api/apps",
    access: "admin",
    answer: json<{ apps: AppDetail[] }>(),
  }),

  /**
   * What an app may do (E18c): Slack's scope names, replacing the whole list.
   * Its tokens hold the new list from the next call; events already queued
   * for it were let through under the old one and are still sent.
   *
   * Logged with what was added and taken away, which is what an operator
   * looks for when an app starts or stops seeing something.
   */
  setAppScopes: endpoint({
    method: "PUT",
    path: "/api/apps/:id/scopes",
    access: "admin",
    confirm: true,
    body: "appScopesBody",
    answer: json<{ app: App }>(),
  }),

  /**
   * A new bot token, replacing every one the app had. For a token that has
   * leaked, and for an admin who closed the dialog before copying the one they
   * were shown at creation, which is otherwise a working app nobody can use.
   *
   * Logged without the token: who replaced which app's credentials is what an
   * operator wants to find afterwards.
   */
  replaceAppToken: endpoint({
    method: "POST",
    path: "/api/apps/:id/token",
    access: "admin",
    confirm: true,
    answer: json<{ token: string }>(),
  }),

  /**
   * A new app-level token (`xapp-`) for Socket Mode, replacing the one the
   * app had and closing the sockets opened with it. Shown this once and
   * stored hashed. It opens sockets and nothing else.
   */
  replaceAppLevelToken: endpoint({
    method: "POST",
    path: "/api/apps/:id/app-token",
    access: "admin",
    confirm: true,
    answer: json<{ token: string }>(),
  }),

  /** Takes the app-level token away, and closes the sockets opened with it. */
  revokeAppLevelToken: endpoint({
    method: "DELETE",
    path: "/api/apps/:id/app-token",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /**
   * How the app is sent events, commands and button presses: posted to its
   * URLs, or over sockets it opens (Socket Mode). Going back to URLs is
   * refused while a subscription or command has no URL, and the refusal
   * names them.
   */
  setAppReceive: endpoint({
    method: "PUT",
    path: "/api/apps/:id/receive",
    access: "admin",
    confirm: true,
    body: "appReceiveBody",
    answer: json<{ app: App }>(),
  }),

  /**
   * A new signing secret. Every request signed from here on uses it, including
   * event deliveries already waiting in the queue, which are signed when they
   * are sent rather than when they were queued. The app refuses them until it
   * has the new secret, which is the point when the old one has leaked.
   */
  replaceSigningSecret: endpoint({
    method: "POST",
    path: "/api/apps/:id/signing-secret",
    access: "admin",
    confirm: true,
    answer: json<{ signingSecret: string }>(),
  }),

  /**
   * An app's signing secret, which its code needs to check this server's
   * signatures (S3). Asks for the password again, as replacing it does, and
   * is logged: anyone who has it can sign requests as this workspace.
   */
  revealSigningSecret: endpoint({
    method: "POST",
    path: "/api/apps/:id/signing-secret/reveal",
    access: "admin",
    confirm: true,
    answer: json<{ signingSecret: string }>(),
  }),

  /**
   * Deletes an app with its tokens, webhooks, commands and event
   * subscriptions. What its bot posted stays.
   */
  deleteApp: endpoint({
    method: "DELETE",
    path: "/api/apps/:id",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /**
   * Makes an incoming webhook that posts to one channel as the app's bot,
   * and adds the bot to that channel. The URL is shown this once.
   */
  createWebhook: endpoint({
    method: "POST",
    path: "/api/apps/:id/webhooks",
    access: "admin",
    confirm: true,
    body: "createWebhookBody",
    answer: json<{ webhook: Webhook; url: string }>(),
    status: 201,
  }),

  /**
   * A new URL for an existing webhook. The secret is the whole of a webhook's
   * authority, so a URL pasted somewhere public has to be replaceable without
   * removing the webhook and choosing its channel again.
   */
  replaceWebhookUrl: endpoint({
    method: "POST",
    path: "/api/webhooks/:id/url",
    access: "admin",
    confirm: true,
    answer: json<{ webhook: Webhook; url: string }>(),
  }),

  /** Deletes an incoming webhook. Its URL stops working at once. */
  deleteWebhook: endpoint({
    method: "DELETE",
    path: "/api/webhooks/:id",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /**
   * Incoming webhook, shaped like Slack's: POST a JSON body with `text` and/or
   * `blocks`. Form-encoded `payload=<json>` is accepted too, since many older
   * integrations send it that way.
   */
  postToWebhook: endpoint({
    method: "POST",
    path: "/hooks/:token",
    access: "public",
    body: "slack",
    answer: text,
  }),

  /**
   * Slack's auth.test. Bolt calls it before it will start, and gives up if it
   * fails, so without it no Bolt app could run against this server at all.
   * `bot_id` is the app's id: this server has no separate bot identity.
   */
  authTest: endpoint({
    method: "POST",
    path: "/api/auth.test",
    access: "bot",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * Slack Web API compatible send, so existing bot code works by pointing at
   * this server. Errors use Slack's `{ok:false, error}` shape.
   */
  chatPostMessage: endpoint({
    method: "POST",
    path: "/api/chat.postMessage",
    access: "bot",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * Slack's apps.connections.open, called with an app-level token: the
   * address of one Socket Mode connection, good once and for a short while.
   * A bot token is refused with `not_allowed_token_type`, as Slack does.
   */
  appsConnectionsOpen: endpoint({
    method: "POST",
    path: "/api/apps.connections.open",
    access: "app",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * Gives an app a slash command, posted to its URL when someone types it.
   * A name already taken, or built in, is refused.
   */
  createCommand: endpoint({
    method: "POST",
    path: "/api/apps/:id/commands",
    access: "admin",
    confirm: true,
    body: "createCommandBody",
    answer: json<{ command: SlashCommand }>(),
    status: 201,
  }),

  /** Removes an app's slash command. */
  deleteCommand: endpoint({
    method: "DELETE",
    path: "/api/commands/:id",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /** Every command anyone can run, for the composer's hint list. */
  listCommands: endpoint({
    method: "GET",
    path: "/api/commands",
    access: "guest",
    answer: json<{ commands: CommandHint[] }>(),
  }),

  /** Runs `/whatever …` typed in a channel. */
  runCommand: endpoint({
    method: "POST",
    path: "/api/channels/:id/commands",
    access: "member",
    body: "runCommandBody",
    answer: json<{ ok: boolean; error?: string; message?: string }>(),
    timeoutMs: 30000,
  }),

  /** Slack's `response_url`: how an app replies after its first few seconds. */
  commandResponse: endpoint({
    method: "POST",
    path: "/api/commands/response/:token",
    access: "public",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  // ---------- people ----------

  /**
   * What administrators have changed, newest first, for a workspace that has
   * to be able to say who deactivated someone or replaced an app's token.
   */
  listAudit: endpoint({
    method: "GET",
    path: "/api/admin/audit",
    access: "admin",
    query: "auditQuery",
    answer: json<{ entries: AuditEntry[]; nextCursor: string | null }>(),
  }),

  /**
   * Everyone with an account, for an admin who has to run this workspace: what
   * they can do, when they were last seen, and whether they use two-step
   * sign-in. Bots are in the list because a forgotten bot is exactly the
   * account worth noticing.
   */
  listAllUsers: endpoint({
    method: "GET",
    path: "/api/admin/users",
    access: "admin",
    answer: json<{
      users: (User & { lastSeenAt: number | null; twoStep: boolean; timeout?: Timeout })[];
    }>(),
  }),

  /**
   * Times someone out for an hour, a day or a week (K24): they keep reading,
   * but do not post, react or join calls, and write only to owners and
   * admins. Owners, admins and apps cannot be timed out. A second time out
   * replaces the first, and `seconds: 0` ends one early. They hear `timeout`.
   */
  timeOutUser: endpoint({
    method: "PUT",
    path: "/api/admin/users/:id/timeout",
    access: "admin",
    confirm: false,
    body: "timeOutBody",
    answer: json<{ timeout: Timeout | null }>(),
  }),

  /**
   * Change what someone can do, or take their access away.
   *
   * The rules are about who may act on whom, and they are deliberately narrow:
   * the owner is untouchable and cannot be locked out of their own server, an
   * admin cannot demote or deactivate another admin (a workspace should not be
   * losable to an argument between two of them), and nobody can act on
   * themselves — an admin cannot quietly promote themselves to owner or lock
   * themselves out by accident.
   */
  updateUserAdmin: endpoint({
    method: "PATCH",
    path: "/api/admin/users/:id",
    access: "admin",
    confirm: ["role", "deactivated"],
    body: "adminUserBody",
    answer: json<{ user: User }>(),
  }),

  /**
   * Password recovery where email cannot do it, because the server sends none
   * or the person has no address there (G10): an admin issues a
   * temporary password and reads it to the person over whatever channel they
   * trust. It is shown once, all their sessions end, and they are expected to
   * change it. Who may be reset is resettable's to say.
   */
  resetPassword: endpoint({
    method: "POST",
    path: "/api/admin/users/:id/password",
    access: "admin",
    confirm: true,
    answer: json<{ temporaryPassword: string }>(),
    timeoutMs: 20000,
  }),

  /**
   * Turns someone's two-step sign-in off, for one who lost their authenticator
   * app and recovery codes (E11). Their devices stay signed in; their next
   * sign-in asks for the password alone, and they can set it up again.
   */
  resetTwoStep: endpoint({
    method: "POST",
    path: "/api/admin/users/:id/two-step/reset",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /**
   * The reported messages waiting for an admin (E12), each with its reports:
   * the message itself even from a conversation the admin is not in, since
   * whoever reported it showed it to them, and null once its author deleted it.
   */
  listReports: endpoint({
    method: "GET",
    path: "/api/admin/reports",
    access: "admin",
    answer: json<{ reports: ReportedMessage[] }>(),
  }),

  /**
   * Settles a reported message (E12): dismissed, removed, or removed with its
   * author deactivated, by People's rules for deactivating. Every open report
   * of it closes, and the record says what was done and to whom, never what
   * the message said.
   */
  resolveReport: endpoint({
    method: "POST",
    path: "/api/admin/reports/:id/resolve",
    access: "admin",
    confirm: false,
    body: "resolveReportBody",
    answer: json<{ ok: true }>(),
    timeoutMs: 20000,
  }),

  /**
   * Hands the workspace to someone else. Only the owner can do it, and they
   * become an admin rather than losing their access — a workspace with no owner
   * is the state this whole area exists to prevent.
   */
  transferOwnership: endpoint({
    method: "POST",
    path: "/api/admin/users/:id/owner",
    access: "owner",
    confirm: true,
    answer: json<{ owner: User; previousOwner: User }>(),
  }),

  // ---------- workspace settings (UX-60) ----------

  /**
   * The workspace's name, for its owner and admins. The host renames it by
   * the same rule, so the two cannot drift apart.
   */
  renameWorkspace: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/name",
    access: "admin",
    confirm: true,
    body: "workspaceNameBody",
    answer: json<{ workspaceName: string }>(),
  }),

  /**
   * Who may join, for its owner and admins: the stored choice every start
   * keeps, and the same one the desktop host changes. Leaving guests allowed
   * signs every guest out at once.
   */
  setAccessPolicy: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/access-policy",
    access: "admin",
    confirm: true,
    body: "accessPolicyBody",
    answer: json<{ accessPolicy: AccessPolicy }>(),
  }),

  /**
   * Link previews for new messages, on or off, for the owner and admins (E2).
   * Turning them off adds none from then on; the previews messages already
   * have stay, and their senders can remove them.
   */
  setLinkPreviews: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/link-previews",
    access: "admin",
    confirm: true,
    body: "linkPreviewsBody",
    answer: json<{ enabled: boolean }>(),
  }),

  /** Workspace settings → Experimental: which features still being tried out are on, for the owner. */
  experimentalSettings: endpoint({
    method: "GET",
    path: "/api/admin/workspace/experimental",
    access: "owner",
    answer: json<{ settings: ExperimentalSettings }>(),
  }),

  /**
   * Turns experimental features on or off, for the owner. Faster database
   * writes takes effect at once and at every start after.
   */
  setExperimentalSettings: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/experimental",
    access: "owner",
    confirm: true,
    body: "experimentalBody",
    answer: json<{ settings: ExperimentalSettings }>(),
  }),

  /** Workspace settings → GIFs (K21). Says which keys are kept, never what they are. */
  gifSettings: endpoint({
    method: "GET",
    path: "/api/admin/workspace/gifs",
    access: "admin",
    answer: json<{ settings: GifSettings }>(),
  }),

  /**
   * Turns GIFs on with a provider, changes how they are rated and loaded, or
   * turns them off (K21). A key is kept on the server and never sent back.
   */
  setGifSettings: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/gifs",
    access: "admin",
    confirm: true,
    body: "gifSettingsBody",
    answer: json<{ settings: GifSettings }>(),
  }),

  /** Runs one search with these settings and says plainly whether it worked (K21). */
  testGifSettings: endpoint({
    method: "POST",
    path: "/api/admin/workspace/gifs/test",
    access: "admin",
    confirm: true,
    body: "gifTestBody",
    answer: json<GifTestResult>(),
  }),

  /** Workspace settings → AI (K30): the model's address and name, whether a key is kept, and which features are on. */
  aiSettings: endpoint({
    method: "GET",
    path: "/api/admin/workspace/ai",
    access: "admin",
    answer: json<{ settings: AiSettings }>(),
  }),

  /**
   * Turns AI on or off, or changes the model's address, name, key or features
   * (K30). The key is kept on the server and never sent to any client.
   */
  setAiSettings: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/ai",
    access: "admin",
    confirm: true,
    body: "aiSettingsBody",
    answer: json<{ settings: AiSettings }>(),
  }),

  /** Sends the model one small request with these settings and says plainly what came back (K30). */
  testAiSettings: endpoint({
    method: "POST",
    path: "/api/admin/workspace/ai/test",
    access: "admin",
    confirm: true,
    body: "aiTestBody",
    answer: json<AiTestResult>(),
    // The server waits up to a minute for a model that is still loading.
    timeoutMs: 70_000,
  }),

  /**
   * A summary for the caller alone of a thread, of a conversation's messages
   * they had not read, or of its recent ones (K30), from what they can read
   * now. Nothing is posted.
   */
  summarise: endpoint({
    method: "POST",
    path: "/api/ai/summary",
    access: "guest",
    body: "aiSummaryBody",
    answer: json<AiSummary>(),
    // The server waits up to 90 seconds for the model.
    timeoutMs: 100_000,
  }),

  /** One message the caller can read, in their language, for them alone (K30). */
  translate: endpoint({
    method: "POST",
    path: "/api/ai/translate",
    access: "guest",
    body: "aiTranslateBody",
    answer: json<AiTranslation>(),
    timeoutMs: 100_000,
  }),

  /**
   * A piece of the caller's own microphone while their call takes notes and
   * they chose Include me (K30b). Refused from anyone else; the audio is
   * written down and dropped.
   */
  notesAudio: endpoint({
    method: "POST",
    path: "/api/huddles/:id/notes/audio",
    access: "guest",
    body: "notesAudioBody",
    answer: json<{ ok: true }>(),
    // The server waits for the transcription before answering.
    timeoutMs: 100_000,
  }),

  /** Keeps adding custom emoji to the owner and admins, or opens it to every member (J12). */
  setEmojiAdding: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/emoji-adding",
    access: "admin",
    confirm: true,
    body: "emojiAddingBody",
    answer: json<{ adminsOnly: boolean }>(),
  }),

  /**
   * Keeps creating channels, notifying a whole channel or inviting people to
   * the owner and admins, or opens each to everyone again (K23). Those left
   * out stay as they are.
   */
  setWorkspacePermissions: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/permissions",
    access: "admin",
    confirm: true,
    body: "workspacePermissionsBody",
    answer: json<{ permissions: WorkspacePermissions }>(),
  }),

  /**
   * The workspace's message rules (K25), for the owner and admins: words it
   * does not allow, links from guests and how many mentions a message may have.
   */
  messageRules: endpoint({
    method: "GET",
    path: "/api/admin/workspace/message-rules",
    access: "admin",
    answer: json<{ rules: MessageRules }>(),
  }),

  /**
   * Sets the workspace's message rules (K25), for the owner and admins. The
   * server checks every message and edit against them; owners and admins are
   * not held to them, and apps only when the rules say so.
   */
  setMessageRules: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/message-rules",
    access: "admin",
    confirm: true,
    body: "messageRulesBody",
    answer: json<{ rules: MessageRules }>(),
  }),

  /** What the workspace sends each new member (K26), for the owner and admins, on or off. */
  welcomeMessage: endpoint({
    method: "GET",
    path: "/api/admin/workspace/welcome",
    access: "admin",
    answer: json<{ welcome: WelcomeMessage }>(),
  }),

  /**
   * Sets what the workspace sends each new member (K26), for the owner and
   * admins. It goes once, as a direct message from the workspace, to each
   * member account made from then on: at its first sign-in, for one made by
   * single sign-on or SCIM. Guests get none.
   */
  setWelcomeMessage: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/welcome",
    access: "admin",
    confirm: true,
    body: "welcomeMessageBody",
    answer: json<{ welcome: WelcomeMessage }>(),
  }),

  /** This account's profile picture, sent whole as the image itself, as the icon is (E9). */
  setAvatar: endpoint({
    method: "PUT",
    path: "/api/me/avatar",
    access: "member",
    body: "image",
    answer: json<{ user: User }>(),
    timeoutMs: 30000,
  }),

  /**
   * Sets the workspace's icon, for the owner and admins, sent whole as the
   * image itself. The answer is its new version.
   */
  setWorkspaceIcon: endpoint({
    method: "PUT",
    path: "/api/admin/workspace/icon",
    access: "admin",
    confirm: true,
    body: "image",
    answer: json<{ iconVersion: string }>(),
    timeoutMs: 30000,
  }),

  /** Removes the icon, for the owner and admins; the workspace shows its coloured square again. */
  removeWorkspaceIcon: endpoint({
    method: "DELETE",
    path: "/api/admin/workspace/icon",
    access: "admin",
    confirm: true,
    answer: json<{ iconVersion: null }>(),
  }),

  /** Slack's views.open: a new form for the person who just asked for one. */
  viewsOpen: endpoint({
    method: "POST",
    path: "/api/views.open",
    access: "bot",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * Slack's views.push: a form on top of the one the person has open from
   * this app, which they come back to when this one closes. With none open,
   * it opens as views.open would.
   */
  viewsPush: endpoint({
    method: "POST",
    path: "/api/views.push",
    access: "bot",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * Slack's views.update: changes a form the person still has open, without
   * a trigger, which is how an app shows "Loading" at once and the real form
   * when it has it. What they typed into an input that keeps its block and
   * action ids stays, as on Slack. A `hash` from an earlier answer refuses
   * the change if the view has changed since, so two updates cannot cross.
   */
  viewsUpdate: endpoint({
    method: "POST",
    path: "/api/views.update",
    access: "bot",
    body: "slack",
    answer: json<SlackAnswer>(),
  }),

  /**
   * The person closed a form: it and anything stacked on it go, and their
   * other devices follow. Their own stack only, so nobody can close another
   * person's form. The app is not told, as on Slack without notify_on_close.
   */
  closeView: endpoint({
    method: "POST",
    path: "/api/views/:id/close",
    access: "member",
    answer: json<{ ok: boolean }>(),
  }),

  /**
   * Someone filled the form in and pressed submit. The values go to the app as
   * Slack's `view_submission`; field errors it answers with come back to the
   * client so they can be shown against the fields they belong to.
   */
  submitView: endpoint({
    method: "POST",
    path: "/api/views/:id/submit",
    access: "member",
    body: "viewSubmitBody",
    answer: json<ViewSubmitted>(),
    timeoutMs: 30000,
  }),

  /**
   * Where this app's button clicks are delivered. Verified the same way a
   * subscription URL is: an endpoint that cannot echo the challenge has not
   * agreed to receive anything, which is also what stops this server being
   * aimed at an unrelated host.
   */
  setInteractivityUrl: endpoint({
    method: "PUT",
    path: "/api/apps/:id/interactivity",
    access: "admin",
    confirm: true,
    body: "interactivityBody",
    answer: json<{ app: App }>(),
  }),

  /**
   * Someone pressed a button. This posts Slack's `block_actions` payload to
   * the owning app and renders whatever comes back, so an integration written
   * for Slack works unchanged.
   */
  runMessageAction: endpoint({
    method: "POST",
    path: "/api/messages/:id/actions",
    access: "member",
    body: "messageActionBody",
    answer: json<{ ok: boolean; error?: string }>(),
    timeoutMs: 30000,
  }),

  // ---------- outgoing event subscriptions ----------

  /**
   * Sends an app's events to a URL, once the URL has echoed Slack's
   * `url_verification` challenge. Without event types it gets every kind.
   */
  createSubscription: endpoint({
    method: "POST",
    path: "/api/apps/:id/subscriptions",
    access: "admin",
    confirm: true,
    body: "createSubscriptionBody",
    answer: json<{ subscription: EventSubscription }>(),
    status: 201,
    timeoutMs: 30000,
  }),

  /** Removes an event subscription, so its URL is sent no more events. */
  deleteSubscription: endpoint({
    method: "DELETE",
    path: "/api/subscriptions/:id",
    access: "admin",
    confirm: true,
    answer: json<{ ok: true }>(),
  }),

  /**
   * Sends again the events a subscription gave up on, oldest first, as far
   * as its queue has room. The rest wait their turn, and the answer counts both.
   */
  retrySubscription: endpoint({
    method: "POST",
    path: "/api/subscriptions/:id/retry",
    access: "admin",
    confirm: false,
    answer: json<{ ok: true; retried: number; waiting: number }>(),
  }),

  /**
   * Queues a message to post at `sendAt`, on the server, so it goes out with
   * the sender's app closed. Sending the same `nonce` again returns the first.
   */
  scheduleMessage: endpoint({
    method: "POST",
    path: "/api/channels/:id/scheduled",
    access: "member",
    body: "scheduleMessageBody",
    answer: json<{ scheduled: ScheduledMessage }>(),
    status: 201,
    timeoutMs: 15000,
  }),

  /** The caller's scheduled messages not yet sent, held and failed ones too, soonest first. */
  listScheduled: endpoint({
    method: "GET",
    path: "/api/scheduled",
    access: "guest",
    answer: json<{ scheduled: ScheduledMessage[] }>(),
  }),

  /** Cancels one of the caller's scheduled messages. */
  cancelScheduled: endpoint({
    method: "DELETE",
    path: "/api/scheduled/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** The recovery path for a held or failed message: a past time sends it now. */
  rescheduleMessage: endpoint({
    method: "PATCH",
    path: "/api/scheduled/:id",
    access: "member",
    body: "rescheduleBody",
    answer: json<{ scheduled: ScheduledMessage }>(),
  }),

  /**
   * Changes the words of a scheduled message not yet sent. `expectedText` is
   * what the caller started from, so an edit made meanwhile is not overwritten.
   */
  editScheduledMessage: endpoint({
    method: "PATCH",
    path: "/api/scheduled/:id/text",
    access: "member",
    body: "editScheduledBody",
    answer: json<{ scheduled: ScheduledMessage }>(),
  }),

  /**
   * Stops a scheduled message repeating. The send already waiting still goes,
   * once; cancel it to send nothing more.
   */
  stopRepeating: endpoint({
    method: "DELETE",
    path: "/api/scheduled/:id/repeat",
    access: "member",
    answer: json<{ scheduled: ScheduledMessage }>(),
  }),

  /** Pins a message to its conversation, for everyone in it to see. */
  pinMessage: endpoint({
    method: "PUT",
    path: "/api/messages/:id/pin",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** Unpins a message. */
  unpinMessage: endpoint({
    method: "DELETE",
    path: "/api/messages/:id/pin",
    access: "member",
    answer: json<{ ok: true }>(),
  }),

  /** A page of a conversation's pinned messages, with how many there are in all. */
  listPins: endpoint({
    method: "GET",
    path: "/api/channels/:id/pins",
    access: "guest",
    query: "pinnedMessagesQuery",
    answer: json<{ messages: Message[]; nextCursor: string | null; total: number }>(),
  }),

  /** Saves a message to the caller's own Saved list. */
  saveMessage: endpoint({
    method: "PUT",
    path: "/api/messages/:id/save",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /** Takes a message off the caller's Saved list. */
  unsaveMessage: endpoint({
    method: "DELETE",
    path: "/api/messages/:id/save",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /**
   * The caller's own settings for one conversation: what it notifies about,
   * muted, starred, its sidebar section, and closing a direct conversation.
   */
  setChannelPrefs: endpoint({
    method: "PATCH",
    path: "/api/channels/:id/prefs",
    access: "guest",
    body: "channelPrefsBody",
    bodyOptional: true,
    answer: json<{ prefs: ChannelPrefs }>(),
  }),

  /** What this account's conversations notify about unless one is set on its own (v53). */
  setNotifyDefault: endpoint({
    method: "PUT",
    path: "/api/me/notify-default",
    access: "guest",
    body: "notifyDefaultBody",
    bodyOptional: true,
    answer: json<{ level: NotifyLevel }>(),
  }),

  /** The hours this account allows notifications (K12); null allows them always. */
  setNotifySchedule: endpoint({
    method: "PUT",
    path: "/api/me/notify-schedule",
    access: "guest",
    body: "notifyScheduleBody",
    answer: json<{ schedule: NotifySchedule | null }>(),
  }),

  /**
   * Whether this account is mailed, at its confirmed address, about direct
   * messages and mentions still unread a while after they came.
   */
  setNotifyEmail: endpoint({
    method: "PUT",
    path: "/api/me/notify-email",
    access: "guest",
    body: "notifyEmailBody",
    answer: json<{ on: boolean }>(),
  }),

  /** Whether this account is done with Getting started (K26): finished, or put away, on every device. */
  setGettingStarted: endpoint({
    method: "PUT",
    path: "/api/me/getting-started",
    access: "member",
    body: "gettingStartedBody",
    answer: json<{ done: boolean }>(),
  }),

  /** This account's keywords (K11): a message holding one notifies as a mention does. */
  keywords: endpoint({
    method: "GET",
    path: "/api/me/keywords",
    access: "guest",
    answer: json<{ keywords: string[] }>(),
  }),

  /** Replaces this account's keywords with the list given, at most 20 (K11). */
  setKeywords: endpoint({
    method: "PUT",
    path: "/api/me/keywords",
    access: "guest",
    body: "keywordsBody",
    answer: json<{ keywords: string[] }>(),
  }),

  /** What waits here, for a device of this account that has another workspace open. */
  unreadSummary: endpoint({
    method: "GET",
    path: "/api/me/unread",
    access: "guest",
    answer: json<UnreadSummary>(),
  }),

  /** Adds a named section to the caller's own sidebar, up to a fixed number of them. */
  createSidebarSection: endpoint({
    method: "POST",
    path: "/api/sidebar-sections",
    access: "guest",
    body: "sidebarSectionBody",
    bodyOptional: true,
    answer: json<{ section: SidebarSection; sections: SidebarSection[] }>(),
    status: 201,
  }),

  /** Renames one of the caller's sidebar sections. */
  renameSidebarSection: endpoint({
    method: "PATCH",
    path: "/api/sidebar-sections/:id",
    access: "guest",
    body: "sidebarSectionBody",
    bodyOptional: true,
    answer: json<{ sections: SidebarSection[] }>(),
  }),

  /** Deletes a section; its conversations go back where they would be. */
  deleteSidebarSection: endpoint({
    method: "DELETE",
    path: "/api/sidebar-sections/:id",
    access: "guest",
    answer: json<{ sections: SidebarSection[] }>(),
  }),

  /**
   * Puts the caller's sidebar sections in the order given, which must name
   * every one of them. Sections changed meanwhile refuse it.
   */
  orderSidebarSections: endpoint({
    method: "PUT",
    path: "/api/sidebar-sections/order",
    access: "guest",
    body: "sidebarSectionOrderBody",
    bodyOptional: true,
    answer: json<{ sections: SidebarSection[] }>(),
  }),

  /** Follows a thread or stops following it, for the caller, by its first message. */
  setThreadFollow: endpoint({
    method: "PUT",
    path: "/api/messages/:id/follow",
    access: "guest",
    body: "threadFollowBody",
    bodyOptional: true,
    answer: json<{ state: ThreadFollow }>(),
  }),

  /** Mutes a thread for the caller, or unmutes it, by its first message. */
  setThreadMute: endpoint({
    method: "PUT",
    path: "/api/messages/:id/mute",
    access: "guest",
    body: "threadMuteBody",
    bodyOptional: true,
    answer: json<{ state: ThreadFollow }>(),
  }),

  /**
   * Reminds the caller about a message at `at`, which must be in the future
   * and within five years. Setting it again moves the time.
   */
  setReminder: endpoint({
    method: "PUT",
    path: "/api/messages/:id/reminder",
    access: "guest",
    body: "reminderBody",
    bodyOptional: true,
    answer: json<{ reminder: Reminder }>(),
  }),

  /** Cancels the caller's reminder about a message, or clears one that is done. */
  cancelReminder: endpoint({
    method: "DELETE",
    path: "/api/messages/:id/reminder",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  /** The caller's reminders, each with the message it is about. */
  listReminders: endpoint({
    method: "GET",
    path: "/api/reminders",
    access: "guest",
    answer: json<{ reminders: ReminderItem[] }>(),
  }),

  /** Marks a thread read up to `seq` for the caller, by its first message. */
  markThreadRead: endpoint({
    method: "POST",
    path: "/api/messages/:id/thread/read",
    access: "guest",
    body: "threadReadBody",
    bodyOptional: true,
    answer: json<{ state: ThreadFollow }>(),
  }),

  /** Marks a thread unread from the reply at `seq` onwards, by its first message. */
  markThreadUnread: endpoint({
    method: "POST",
    path: "/api/messages/:id/thread/unread",
    access: "guest",
    body: "markUnreadBody",
    answer: json<{ state: ThreadFollow }>(),
  }),

  /**
   * The threads the caller follows, latest reply first, or only those with
   * unread replies.
   */
  listFollowedThreads: endpoint({
    method: "GET",
    path: "/api/threads/followed",
    access: "guest",
    query: "followedThreadsQuery",
    answer: json<{ threads: FollowedThread[]; nextCursor: string | null }>(),
  }),

  /**
   * The newest message in each direct conversation the caller is in, newest
   * first, so a list of direct messages can say who said what last. Replies
   * in a thread count only when also sent to the conversation.
   */
  latestDirectMessages: endpoint({
    method: "GET",
    path: "/api/conversations/latest",
    access: "member",
    answer: json<{ messages: Message[] }>(),
  }),

  /** A page of the caller's saved messages, most recently saved first. */
  listSaved: endpoint({
    method: "GET",
    path: "/api/saved",
    access: "guest",
    query: "savedMessagesQuery",
    answer: json<{ messages: Message[]; nextCursor: string | null }>(),
  }),

  // ---------- invites & search ----------

  /**
   * Makes an invite code, which may run out after some hours or uses. The
   * owner, admins and members an admin allowed may make one.
   */
  createInvite: endpoint({
    method: "POST",
    path: "/api/invites",
    access: "member",
    body: "createInviteBody",
    bodyOptional: true,
    answer: json<{ invite: Invite }>(),
    status: 201,
  }),

  /**
   * The invites someone can do something about: every one for an administrator,
   * and a member's own for everyone else. Codes are credentials for an
   * invite-only workspace, so a member is never shown anyone else's.
   */
  listInvites: endpoint({
    method: "GET",
    path: "/api/invites",
    access: "member",
    answer: json<{ invites: Invite[] }>(),
  }),

  /**
   * Withdraws an invite, for a link that has been shared further than meant.
   * Its creator or an administrator may; anyone else is told there is no such
   * invite, so trying codes cannot confirm which ones exist.
   */
  revokeInvite: endpoint({
    method: "DELETE",
    path: "/api/invites/:code",
    access: "member",
    answer: json<{ invite: Invite }>(),
  }),

  /**
   * Emails someone an invite of their own (G10): a new code that works once,
   * for 7 days, so a mailed link lets in only the person it went to. Whoever
   * may make an invite may send one. Nothing is kept when the mail server
   * does not take it.
   */
  emailInvite: endpoint({
    method: "POST",
    path: "/api/invites/email",
    access: "member",
    body: "emailInviteBody",
    answer: json<{ invite: Invite }>(),
    status: 201,
    timeoutMs: 30000,
  }),

  /**
   * The Activity list, newest first: unread messages, mentions of the caller,
   * or unread replies in threads they follow, chosen by `mode`.
   */
  activity: endpoint({
    method: "GET",
    path: "/api/activity",
    access: "guest",
    query: "activityQuery",
    answer: json<{ messages: Message[]; nextCursor: ID | null }>(),
  }),

  /**
   * Other people's reactions to the caller's messages, newest first, one
   * entry per message and emoji (K13). Only messages in conversations the
   * caller is in, and only the newest few thousand reactions, so a busy
   * channel cannot fill it. `seenAt` and `unseen` say which entries are new.
   */
  reactionActivity: endpoint({
    method: "GET",
    path: "/api/activity/reactions",
    access: "guest",
    query: "reactionActivityQuery",
    answer: json<{
      reactions: ReactionActivity[];
      nextCursor: string | null;
      seenAt: number;
      unseen: number;
    }>(),
  }),

  /**
   * Marks the reactions to the caller's messages seen up to `upTo`, or up to
   * now, on every device of theirs. A mark never moves back.
   */
  seeReactions: endpoint({
    method: "POST",
    path: "/api/activity/reactions/seen",
    access: "guest",
    body: "seeReactionsBody",
    answer: json<{ seenAt: number; unseen: number }>(),
  }),

  // Reads notes that someone removed this account from channels, which clears
  // them on every device. One already read, or not this account's, is passed over.
  readChannelRemovals: endpoint({
    method: "POST",
    path: "/api/activity/removals/read",
    access: "guest",
    body: "readRemovalsBody",
    answer: json<{ ids: ID[] }>(),
  }),

  /**
   * Searches the messages the caller can read, by words and modifiers such as
   * `from:`, `in:`, `has:` and `before:`. `sort` puts them newest first (the
   * default), oldest first or best match first. `tz` says which calendar the
   * dates are in.
   */
  search: endpoint({
    method: "GET",
    path: "/api/search",
    access: "guest",
    query: "searchQuery",
    answer: json<{ messages: Message[]; nextCursor: string | null }>(),
  }),

  // ---------- push to a closed browser (G09) ----------

  /** The server's public key, which a browser subscribes to pushes with. */
  pushKey: endpoint({
    method: "GET",
    path: "/api/push/key",
    access: "guest",
    answer: json<{ publicKey: string }>(),
  }),

  /**
   * Keeps this session's browser push subscription, replacing any it had. It
   * goes when the session ends. `preview` is how much a push may say.
   */
  addPushSubscription: endpoint({
    method: "PUT",
    path: "/api/push/subscription",
    access: "guest",
    body: "pushSubscriptionBody",
    answer: json<{ ok: true }>(),
  }),

  /** Stops pushes to this session's browser. */
  removePushSubscription: endpoint({
    method: "DELETE",
    path: "/api/push/subscription",
    access: "guest",
    answer: json<{ ok: true }>(),
  }),

  // The panels the extensions add to Workspace settings, for the owner (P9).
  extensionSettings: endpoint({
    method: "GET",
    path: "/api/admin/extension-settings",
    access: "owner",
    answer: json<{ panels: SettingsPanel[] }>(),
  }),
};

/**
 * Routes an extension offers at paths of its own (P9), which the server names
 * in `ServerInfo.signIn` and in settings panels: a client calls each at the
 * path it was given, and the extension declares each at that path.
 */
export const extensionRoutes = {
  /** A one-time sign-in code, and the secret the client began with, for a session. */
  redeemSignIn: {
    method: "POST",
    access: "public",
    body: "redeemSignInBody",
    answer: json<SignedIn>(),
    timeoutMs: 20_000,
  },
  /** Whether the signed-in person has linked their account to this way of signing in. */
  signInConnection: { method: "GET", access: "member", answer: json<SignInConnection>() },
  /** Where to link it: a path on this server, opened in a browser. */
  connectSignIn: {
    method: "POST",
    access: "guest",
    body: "connectSignInBody",
    bodyOptional: true,
    answer: json<ConnectSignIn>(),
  },
  disconnectSignIn: { method: "DELETE", access: "member", answer: json<SignInConnection>() },
  /** A settings panel's values, as `{ [key]: value }`, for the owner. */
  saveSettings: {
    method: "PUT",
    access: "owner",
    confirm: true,
    body: "settingsValuesBody",
    bodyOptional: true,
    answer: json<{ ok: true }>(),
    timeoutMs: 20_000,
  },
  /** A settings panel's button, for the owner (P10). */
  settingsAction: {
    method: "POST",
    access: "owner",
    confirm: true,
    answer: json<SettingsActionResult>(),
    timeoutMs: 20_000,
  },
} as const satisfies Record<string, Omit<EndpointSpec, "path">>;
