import type {
  AccessPolicy,
  WorkspacePermissions,
  Channel,
  ChannelPrefs,
  ChannelRemoval,
  CustomEmoji,
  Friendship,
  ID,
  Message,
  ModalView,
  NotifyLevel,
  User,
  ThreadFollow,
  Reminder,
  ServerNotice,
  SidebarSection,
  UserGroup,
} from "./entities.js";
import type { Timeout } from "./moderation.js";
import type { HuddleAskRefusal, HuddleRing, HuddleSignal } from "./huddle.js";
import type { MemberNotice } from "./plan.js";
import type { NotifySchedule } from "./notifySchedule.js";
import type { GifsOn } from "./gifs.js";
import type { AiOn, HuddleNotes } from "./ai.js";

/**
 * Durable workspace events. Every mutation appends one to the event log and
 * gets a monotonically increasing `seq`. Clients track `lastSeq` and replay
 * missed events on reconnect.
 *
 * A `message.updated` that says `previewsOnly` changes only the message's link
 * previews, found or removed (E2). It is not an edit, so apps are not told and
 * nothing quoting the message changes. An edit leaves it out. One that says
 * `pollOnly` changes only its poll: votes, or its closing (E6), in the same way.
 */
export type WorkspaceEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.updated"; message: Message; previewsOnly?: true; pollOnly?: true }
  | { type: "message.deleted"; channelId: ID; messageId: ID; threadRootId: ID | null }
  | { type: "reaction.added"; channelId: ID; messageId: ID; emoji: string; userId: ID }
  | { type: "reaction.removed"; channelId: ID; messageId: ID; emoji: string; userId: ID }
  | { type: "pin.added"; channelId: ID; messageId: ID; userId: ID }
  | { type: "pin.removed"; channelId: ID; messageId: ID }
  | { type: "history.removed"; channelId: ID; rootIds: ID[] } // Whole threads retention took; see applyRetention.
  | { type: "channel.created"; channel: Channel }
  | { type: "channel.updated"; channel: Channel }
  | { type: "member.joined"; channelId: ID; userId: ID }
  | { type: "member.left"; channelId: ID; userId: ID }
  | { type: "user.joined"; user: User }
  | { type: "user.updated"; user: User };

export interface EventEnvelope {
  seq: number;
  event: WorkspaceEvent;
}

/** Ephemeral events — never logged, never replayed. */
export type EphemeralEvent =
  | { type: "channel.read"; channelId: ID; seq: number }
  /**
   * A read cursor deliberately moved backwards. Separate from `channel.read`
   * because that one only ever advances, and this one must not be treated as
   * a stale echo of a higher cursor.
   */
  | { type: "channel.unread"; channelId: ID; seq: number }
  | {
      type: "channel.access";
      channelId: ID;
      channel: Channel | null;
      membership: {
        lastReadSeq: number;
        /** See `ReadySnapshot.memberships`. */
        repliesReadSeq: number;
        prefs: ChannelPrefs;
      } | null;
    }
  | { type: "friends"; friends: Friendship[] }
  /**
   * The people this account has blocked, after any change (E12). Private to
   * its own sockets: whoever is blocked is told nothing.
   */
  | { type: "blocks"; blocked: ID[] }
  /** This account's keywords after a change (K11), to its own sockets. */
  | { type: "keywords"; keywords: string[] }
  /** Whether this account is done with Getting started, after a change (K26), to its own sockets. */
  | { type: "gettingStarted"; done: boolean }
  /**
   * How many reported messages wait for an admin now (E12). Told to the owner
   * and admins only, at each report and each one resolved.
   */
  | { type: "reports"; open: number }
  | { type: "typing"; channelId: ID; userId: ID }
  | { type: "presence"; userId: ID; presence: Presence }
  /**
   * The workspace has a new name, replacing the one the ready snapshot gave.
   * A client that misses it gets the new name from its next snapshot. `by`
   * is who renamed it, or null for the host.
   */
  | { type: "workspace.renamed"; workspaceName: string; by: ID | null }
  /**
   * Who may join changed, replacing what the ready snapshot gave. Told to
   * everyone signed in, since the Join screen tells anyone who asks.
   */
  | { type: "workspace.accessPolicy"; accessPolicy: AccessPolicy }
  /**
   * The workspace's icon changed, replacing the version the ready snapshot
   * gave: a new one, or null when it was removed. Told to everyone signed in,
   * since the Join screen shows it to anyone who asks.
   */
  | { type: "workspace.icon"; iconVersion: string | null }
  /**
   * Link previews were turned on or off for the workspace, replacing what the
   * ready snapshot gave. Told to everyone signed in.
   */
  | { type: "workspace.linkPreviews"; enabled: boolean }
  /** GIFs were turned on, off or changed (K21), replacing what the ready snapshot gave. */
  | { type: "workspace.gifs"; gifs: GifsOn | null }
  /** AI was turned on, off or its features changed (K30), replacing what the ready snapshot gave. */
  | { type: "workspace.ai"; ai: AiOn | null }
  /** A custom emoji was added or removed (J12). Told to everyone signed in. */
  | { type: "emoji.added"; emoji: CustomEmoji }
  | { type: "emoji.removed"; id: ID; name: string }
  /** Adding custom emoji was kept to admins, or opened to members again. */
  | { type: "workspace.emojiAdding"; adminsOnly: boolean }
  /** What the owner and admins keep to themselves changed (K23). Told to everyone signed in. */
  | { type: "workspace.permissions"; permissions: WorkspacePermissions }
  /** This account was timed out, or its time out ended early; null when it ends (K24). */
  | { type: "timeout"; timeout: Timeout | null }
  /**
   * A user group was made, or its handle, name, description or people
   * changed (J13). Told to everyone signed in but guests, who see none.
   */
  | { type: "userGroup.saved"; group: UserGroup }
  | { type: "userGroup.deleted"; id: ID }
  /** Private to one user's own sockets, so their devices stay in step. */
  | { type: "saved"; messageId: ID; saved: boolean }
  /** This user's follow state for one thread, so their devices stay in step. */
  | { type: "thread.follow"; state: ThreadFollow }
  /**
   * One of this user's reminders was set, changed or came due. Coming due
   * carries the message, for the notification. Private to their own sockets.
   */
  | { type: "reminder"; reminder: Reminder; message?: Message }
  /**
   * One of this user's reminders is gone: done, cancelled, or its message
   * deleted or out of their reach. Private to their own sockets.
   */
  | { type: "reminder.removed"; messageId: ID }
  /**
   * Someone else removed this user from a channel; the note waits in their
   * Activity until read. Private to their own sockets.
   */
  | { type: "channel.removal"; removal: ChannelRemoval }
  /** Notes of removals this user read, gone from every device of theirs. */
  | { type: "channel.removals.read"; ids: ID[] }
  /**
   * Someone else reacted to one of this user's messages, or took a reaction
   * back (K13), so Activity's Reactions tab reads its list again. `unseen` is
   * how many of its entries are new now. Private to their own sockets.
   */
  | { type: "reactions.changed"; unseen: number }
  /** This user saw their reactions up to `seenAt`, on one of their devices. */
  | { type: "reactions.seen"; seenAt: number; unseen: number }
  /**
   * What this user chose in an anonymous poll, which no message says (E6):
   * option places, empty once they take their vote back. Private to their own
   * sockets.
   */
  | { type: "poll.choices"; messageId: ID; choices: number[] }
  /**
   * This account's sidebar sections, in their order, after any change to
   * them (E8). Private to their own sockets.
   */
  | { type: "sidebar.sections"; sections: SidebarSection[] }
  /**
   * What this account's conversations notify about unless one was set on its
   * own, after a change (v53). Private to their own sockets.
   */
  | { type: "notify.default"; level: NotifyLevel }
  /** The hours this account allows notifications, after a change (K12). Private to their own sockets. */
  | { type: "notify.schedule"; schedule: NotifySchedule | null }
  /** Whether this account is mailed about what it missed, after a change. Private to their own sockets. */
  | { type: "notify.email"; on: boolean }
  /**
   * This user's queue of messages to send later changed: one was queued,
   * edited, moved, cancelled, sent, held for a new reason or given up on. Read
   * `GET /api/scheduled` for what it holds now. Private to their own sockets.
   */
  | { type: "scheduled" }
  | { type: "prefs"; channelId: ID; prefs: ChannelPrefs }
  /** This user's unread mention count per conversation, replacing what it had. */
  | { type: "mentions"; counts: Record<ID, number> }
  | {
      type: "huddle.participants";
      channelId: ID;
      userIds: ID[];
      /**
       * Who has a hand raised, first raised first (K17); left out when nobody
       * has. Optional, so an app from before K17 reads the roster as it did.
       */
      hands?: ID[];
    }
  /**
   * Sender-only admission result, correlated to this device's join attempt,
   * with who has a hand raised as it is then (K17), as `huddle.participants`.
   */
  | {
      type: "huddle.join.result";
      channelId: ID;
      requestId: string;
      accepted: true;
      hands?: ID[];
    }
  | {
      type: "huddle.join.result";
      channelId: ID;
      requestId: string;
      accepted: false;
      message: string;
      retryAfterMs?: number;
    }
  /**
   * Told only to the device that held this person's place in a huddle, when
   * they joined it from another device: that one is in the call now.
   */
  | { type: "huddle.moved"; channelId: ID }
  /** A relayed WebRTC handshake payload from one peer. */
  | { type: "huddle.signal"; channelId: ID; from: ID; signal: HuddleSignal }
  /**
   * Someone in the huddle reacted (K17), told to each device in it, the
   * sender's too. An app from before K17 does not know the type and drops it.
   */
  | { type: "huddle.react"; channelId: ID; from: ID; emoji: string }
  /**
   * A direct message's huddle ringing, as it is now (E10), to its caller and
   * everyone it rang, at each change. `ring.ringing` empty means it is over.
   */
  | { type: "huddle.ring"; ring: HuddleRing }
  /**
   * Told only to the device that asked: the person was not rung (K18),
   * `unavailable` saying no more than a decline would, whether they paused
   * notifications or blocked the asker.
   */
  /** A call started or stopped taking notes, or someone chose (K30b); null once over. */
  | { type: "huddle.notes"; channelId: ID; notes: HuddleNotes | null }
  | {
      type: "huddle.ask.refused";
      channelId: ID;
      userId: ID;
      reason: HuddleAskRefusal;
      retryAfterMs?: number;
    }
  /**
   * A reply only the recipient sees — how a slash command answers privately.
   * It is never stored, so it disappears on reload, exactly like Slack's.
   */
  | {
      type: "ephemeral.message";
      channelId: ID;
      /** Local id, so the client can key and dismiss it. */
      id: ID;
      /** The bot (or user) it is shown as coming from. */
      userId: ID;
      text: string;
      createdAt: number;
    }
  /**
   * An app is asking this one person to fill in a form, or changed one they
   * have open. Like an ephemeral message it is not stored: closing the app
   * loses it, which is what a modal that has not been submitted should do.
   * `stack` is every form they have open, bottom first, ending with `view`,
   * the one to show (E18b).
   */
  | { type: "view.open"; view: ModalView; stack: ModalView[] }
  /** Forms this person no longer has open: closed on another device, or by the app. */
  | { type: "view.close"; viewIds: ID[] };

export type Presence = "online" | "away" | "offline";

/** Sent by the server immediately after a successful WS hello. */
export interface ReadySnapshot {
  type: "ready";
  seq: number;
  /** Null replaces history; otherwise replay follows from this cursor. */
  replayFrom: number | null;
  /**
   * Which event log `seq` counts. Another than a client last heard means the
   * server lost or went back on events it had sent, so the client replaces its
   * history whatever `replayFrom` says. Absent from older servers.
   */
  logId?: string;
  self: User;
  users: User[];
  channels: Channel[];
  memberships: {
    channelId: ID;
    /** Reads what the channel shows: its messages, and replies also sent to it. */
    lastReadSeq: number;
    /**
     * Replies in a thread this account has no read cursor for count as read up
     * to here: where the channel cursor stood when the server began reading
     * replies through their threads, or where the workspace was on joining.
     */
    repliesReadSeq: number;
    prefs: ChannelPrefs;
  }[];
  /** Latest message seq per channel the user belongs to, for unread badges. */
  channelLastSeq: Record<ID, number>;
  /** Who is online. Anyone missing is offline. */
  presence: Record<ID, Presence>;
  savedMessageIds: ID[];
  mentionCounts: Record<ID, number>;
  /** Follow state and thread read cursors. */
  threadFollows: ThreadFollow[];
  /** Live huddles the user can see: channelId -> participant ids. */
  huddles: Record<ID, ID[]>;
  /** The rings this account is part of, calling or called (E10). */
  huddleRings: HuddleRing[];
  /** Calls the account can see that are taking notes (K30b). */
  huddleNotes?: HuddleNotes[];
  /**
   * The server's clock as it sent this, so a client can tell how far off its
   * own is: reminders and scheduled messages go by the time the device chose.
   */
  serverTime: number;
  /** This account's reminders it can still reach, waiting and due (E4). */
  reminders: Reminder[];
  /** Notes that someone removed this account from channels, not yet read, newest first. */
  channelRemovals: ChannelRemoval[];
  /** When this account last saw the reactions to its messages (K13). */
  reactionsSeenAt: number;
  /** How many of Activity's Reactions entries are newer, up to `UNSEEN_REACTIONS_MAX`. */
  unseenReactions: number;
  /** What this account chose in each anonymous poll it voted in and can still read (E6). */
  pollChoices: Record<ID, number[]>;
  /** This account's sidebar sections, in their order (E8). */
  sidebarSections: SidebarSection[];
  /** What this account's conversations notify about unless one was set on its own (v53). */
  notifyDefault: NotifyLevel;
  /** The hours this account allows notifications (K12), or null for always. */
  notifySchedule: NotifySchedule | null;
  /** Whether this account is mailed about direct messages and mentions it missed. */
  notifyEmail: boolean;
  accessPolicy: AccessPolicy;
  /** The workspace icon's version, which changes with its image, or null when there is none. */
  iconVersion: string | null;
  /** Whether this server adds link previews to new messages now. */
  linkPreviews: boolean;
  /** Who supplies GIFs and how their pictures load, or null while GIFs are off (K21). */
  gifs: GifsOn | null;
  /** Which AI features members may use, or null while AI is off (K30). */
  ai: AiOn | null;
  /** The workspace's own emoji, by name (J12). */
  customEmoji: CustomEmoji[];
  /** Whether only the owner and admins may add custom emoji. */
  emojiAddingAdminsOnly: boolean;
  /** What the owner and admins keep to themselves (K23). */
  workspacePermissions: WorkspacePermissions;
  /** This account's time out while it lasts (K24); absent otherwise. */
  timeout?: Timeout;
  /** The workspace's user groups with who is in each (J13); none for a guest. */
  userGroups: UserGroup[];
  workspaceName: string;
  /** Stable across address/name changes and backup restores. */
  workspaceId: ID;
  friends: Friendship[];
  blocked: ID[];
  /** This account's keywords (K11): a message holding one notifies as a mention does. */
  keywords: string[];
  /**
   * Whether this account finished or put away Getting started (K26), on every
   * device. Accounts from before K26 count as done.
   */
  gettingStartedDone: boolean;
  /** How many reported messages wait for an admin (E12). Given to the owner and admins only. */
  openReports?: number;
  /**
   * How many members the plan includes, when the host set it (P5). Given to
   * the owner and admins only, who are offered a bigger plan past it.
   */
  memberNotice?: MemberNotice;
  /**
   * What the server's extensions tell the owner and admins now, such as a
   * license running out (P6). Given to them only; absent when there is none.
   */
  notices?: ServerNotice[];
  /**
   * Which browser client this server hands out now: the hash of the files its
   * build was made from (`inputs` in the web build's `build.json`). A tab
   * whose own build differs was opened before an update, and the files it
   * loads later are gone. Absent when the server serves no client, or one
   * without a `build.json`.
   */
  webBuild?: string;
}

/**
 * The codes a server closes a socket with. `comeBack` is the standard code for
 * a server that restarts: it is stopping and expected back, or up but has this
 * socket start over to be sent what it missed. Either way the client tries
 * again soon. The last three are refusals a reconnect cannot cure, each named
 * by the `error` frame sent just before.
 */
export const SOCKET_CLOSE = {
  comeBack: 1012,
  invalidMessage: 4000,
  protocol_mismatch: 4002,
  auth_failed: 4003,
  password_change_required: 4004,
} as const;

/** Refusals that end a session's socket until somebody acts. */
export const SOCKET_REFUSALS = [
  "auth_failed",
  "protocol_mismatch",
  "password_change_required",
] as const;
export type SocketRefusal = (typeof SOCKET_REFUSALS)[number];

export type ServerToClient =
  | ReadySnapshot
  | { type: "synced"; seq: number }
  | { type: "event"; envelope: EventEnvelope }
  | { type: "ephemeral"; event: EphemeralEvent }
  | {
      type: "error";
      code: SocketRefusal;
      message: string;
      /**
       * The protocol this server speaks, with protocol_mismatch, so the client
       * can say which side to update. A version-1 server left it out.
       */
      protocolVersion?: number;
    }
  | { type: "pong" };
