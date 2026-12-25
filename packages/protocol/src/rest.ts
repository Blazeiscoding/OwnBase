import * as z from "./zod.js";
import {
  ACCESS_POLICIES,
  APP_RECEIVE,
  APP_SCOPES,
  GROUP_COLORS,
  NOTIFY_LEVELS,
  REPORT_NOTE_MAX,
  REPORT_REASONS,
  REPORT_RESOLUTIONS,
  MESSAGE_TEXT_MAX,
  SIDEBAR_SECTIONS_MAX,
  SIDEBAR_SECTION_NAME_MAX,
  POLL_OPTION_MAX,
  POLL_OPTIONS_MAX,
  POLL_OPTIONS_MIN,
  POLL_QUESTION_MAX,
  VOICE_MAX_MS,
  VOICE_WAVEFORM_POINTS,
} from "./entities.js";
import { SLOWMODE_CHOICES, TIMEOUT_CHOICES, TIMEOUT_REASON_MAX } from "./moderation.js";
import {
  MESSAGE_RULE_MENTIONS_MAX,
  MESSAGE_RULE_WORD_MAX,
  MESSAGE_RULE_WORDS_MAX,
} from "./contentRules.js";
import { FILE_KINDS, SEARCH_SORTS, currentZoneName, isTimeZone } from "./search.js";
import { idSchema } from "./socket.js";
import { appEventType } from "./appEvents.js";
import { COMMAND_NAME } from "./commands.js";
import { EMAIL_MAX, isEmailAddress } from "./email.js";
import { PAGE_ID_CHARS } from "./pageLinks.js";
import { NOTIFICATION_PREVIEWS } from "./notify.js";
import type { NotifyScheduleKind } from "./notifySchedule.js";
import { KEYWORD_LENGTH_MAX, KEYWORDS_MAX } from "./keywords.js";
import { AI_ADDRESS_MAX, AI_KEY_MAX, AI_MODEL_MAX, AI_NOTES_CHUNK_MAX_BYTES } from "./ai.js";
import {
  GIF_ADDRESS_MAX,
  GIF_KEY_MAX,
  GIF_LOADING,
  GIF_PROVIDERS,
  GIF_QUERY_MAX,
  GIF_RATINGS,
  GIF_SEARCHES,
} from "./gifs.js";
import {
  CHANNEL_DESCRIPTION_MAX,
  CHANNEL_NAME_MAX,
  CHANNEL_TOPIC_MAX,
  DISPLAY_NAME_MAX,
  GROUP_DM_OTHERS_MAX,
  HANDLE_CHARS,
  HANDLE_MAX,
  HANDLE_MIN,
  KNOWN_DEVICE_MAX,
  PASSWORD_MAX,
  PASSWORD_MIN,
  RECOVERY_CODE_MAX,
  SEARCH_WORDS_MAX,
  STATUS_TEXT_MAX,
  TWO_STEP_CODE_MAX,
  USER_GROUP_CHANNELS_MAX,
  USER_GROUP_DESCRIPTION_MAX,
  USER_GROUP_NAME_MAX,
  USER_GROUPS_PER_RULE_MAX,
} from "./limits.js";
import { ABOUT_MAX, PHONE_MAX, PRONOUNS_MAX, TITLE_MAX, aboutText, oneLine } from "./profile.js";

export const handleSchema = z
  .string()
  .min(HANDLE_MIN)
  .max(HANDLE_MAX)
  .regex(HANDLE_CHARS, "lowercase letters, digits, . _ - only");

export const registerBody = z.object({
  handle: handleSchema,
  displayName: z.string().min(1).max(DISPLAY_NAME_MAX),
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
  inviteCode: z.string().optional(),
  /** Proves the first account is being created by whoever runs the server. */
  claimCode: z.string().max(128).optional(),
});

/** A one-time sign-in code from a way of signing in besides a password (P9), and its secret. */
export const redeemSignInBody = z.object({
  code: z.string().max(256),
  verifier: z.string().max(256),
});

/**
 * Linking a way of signing in with the code it mailed (S3): the attempt its
 * first answer named, and the code from the mail. Left out, linking starts.
 */
export const connectSignInBody = z.object({
  attempt: z.string().max(64).optional(),
  code: z.string().trim().max(16).optional(),
});

/** A settings panel's values, by field key (P9). */
export const settingsValuesBody = z.record(z.string().max(64), z.union([z.string(), z.boolean()]));

/** Joining as a guest, where the workspace allows it: a name and nothing else. */
export const guestJoinBody = z.object({
  displayName: z.string().trim().min(1).max(DISPLAY_NAME_MAX),
});

/** A guest choosing to keep their identity as an ordinary account. */
export const guestAccountBody = z.object({
  handle: handleSchema,
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});

export const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(PASSWORD_MAX),
  newPassword: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});

export const loginBody = z.object({
  handle: handleSchema,
  password: z.string().min(1).max(PASSWORD_MAX),
  /**
   * This client can answer a second step (E11). An account with two-step
   * sign-in is refused to one that does not say so, which could not finish.
   */
  twoStep: z.literal(true).optional(),
  /**
   * The id this device was given when it last signed in to this handle (S3).
   * A right one spends a budget of its own in place of the handle's, which
   * guessing from many networks can use up.
   */
  knownDevice: z.string().min(1).max(KNOWN_DEVICE_MAX).optional(),
});

/**
 * The second proof an account with two-step sign-in gives with its password
 * when it shows again that it is its owner (S3): a code from its app, or one
 * of its recovery codes. Other accounts give neither.
 */
const secondProof = {
  code: z.string().min(1).max(TWO_STEP_CODE_MAX).optional(),
  recoveryCode: z.string().min(1).max(RECOVERY_CODE_MAX).optional(),
};
const oneProofAtMost = [
  (body: { code?: string; recoveryCode?: string }) =>
    body.code === undefined || body.recoveryCode === undefined,
  { error: "a code or a recovery code, not both" },
] as const;

/** The second step of signing in (E11): the first step's challenge, and a code or a recovery code. */
export const twoStepSignInBody = z
  .object({
    challenge: z.string().min(1).max(128),
    code: z.string().min(1).max(TWO_STEP_CODE_MAX).optional(),
    recoveryCode: z.string().min(1).max(RECOVERY_CODE_MAX).optional(),
  })
  .refine((body) => (body.code === undefined) !== (body.recoveryCode === undefined), {
    error: "a code or a recovery code",
  });

/** A report of a message (E12): why, and anything the reporter adds. */
export const reportMessageBody = z.object({
  reason: z.enum(REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).optional(),
});

export const resolveReportBody = z.object({ action: z.enum(REPORT_RESOLUTIONS) });

/** Proves it is this account's owner before its two-step sign-in changes (E11). */
export const twoStepPasswordBody = z
  .object({ password: z.string().min(1).max(PASSWORD_MAX), ...secondProof })
  .refine(...oneProofAtMost);

/** Proves it is this account's owner before a change that asks for it, see `EndpointSpec.confirm`. */
export const confirmPasswordBody = z
  .object({ password: z.string().min(1).max(PASSWORD_MAX), ...secondProof })
  .refine(...oneProofAtMost);

/** An email address as people type one; see `isEmailAddress`. */
export const emailAddress = z
  .string()
  .trim()
  .max(EMAIL_MAX)
  .refine(isEmailAddress, "an email address");

/** An address for this account, with its password (G10): a stolen session cannot add one. */
export const setEmailBody = z
  .object({
    email: emailAddress,
    /** Left out by an account that signs in by single sign-on alone, which signs in again instead (P9). */
    password: z.string().min(1).max(PASSWORD_MAX).optional(),
    ...secondProof,
  })
  .refine(...oneProofAtMost);

/** The token from a link that was emailed (G10). */
export const emailLinkBody = z.object({ token: z.string().min(1).max(128) });

/** Asks for a link to set a new password (G10). */
export const forgotPasswordBody = z.object({ email: emailAddress });

/** A new password, with the token from the emailed link (G10). */
export const resetPasswordBody = z.object({
  token: z.string().min(1).max(128),
  password: z.string().min(PASSWORD_MIN).max(PASSWORD_MAX),
});

/** Where to email an invite link (G10). */
export const emailInviteBody = z.object({ email: emailAddress });

/** A code from the authenticator app, to turn two-step sign-in on (E11). */
export const twoStepCodeBody = z.object({ code: z.string().min(1).max(TWO_STEP_CODE_MAX) });

export const updateMeBody = z.object({
  displayName: z.string().min(1).max(DISPLAY_NAME_MAX).optional(),
  statusText: z.string().max(STATUS_TEXT_MAX).optional(),
  statusEmoji: z.string().max(32).optional(),
  /**
   * When the status clears itself, epoch ms; null to keep it until changed.
   * A status set without one keeps no earlier one's.
   */
  statusExpiresAt: z.number().int().positive().nullable().optional(),
  /** Snooze notifications until this epoch ms; null clears it. */
  dndUntil: z.number().int().nullable().optional(),
  /**
   * An IANA time zone, such as this device's own; null forgets it (E9). Kept
   * under its current name: "Asia/Calcutta", as Chromium says, is "Asia/Kolkata".
   */
  timeZone: z
    .string()
    .max(64)
    .refine((zone) => isTimeZone(zone), "an IANA time zone")
    .transform((zone) => currentZoneName(zone))
    .nullable()
    .optional(),
  /** Away by hand, until set back (E9). */
  away: z.boolean().optional(),
  /** Pronouns, a title and About (K27); "" removes one. */
  pronouns: z.string().max(PRONOUNS_MAX).transform(oneLine).optional(),
  /** Refused for a member while the identity provider sets titles. */
  title: z.string().max(TITLE_MAX).transform(oneLine).optional(),
  about: z.string().max(ABOUT_MAX).transform(aboutText).optional(),
  /** Shown to members only; a guest has none. */
  phone: z.string().max(PHONE_MAX).transform(oneLine).optional(),
});

export const channelPrefsBody = z.object({
  /** Chosen for this conversation alone, which stops it following the default. */
  notifyLevel: z.enum(NOTIFY_LEVELS).optional(),
  /** False puts it back on the account's default (v53); true keeps `notifyLevel`. */
  notifyChosen: z.boolean().optional(),
  muted: z.boolean().optional(),
  starred: z.boolean().optional(),
  /** The sidebar section to keep it in, or null for none (E8). */
  sectionId: idSchema.nullable().optional(),
  /** Closes a direct conversation until something newer than this seq; null shows it (v52). */
  hiddenSeq: z.number().int().min(0).nullable().optional(),
});

/**
 * `PUT /api/push/subscription`: a browser's push subscription, as
 * `PushSubscription.toJSON()` gives it, with how much its pushes may say.
 */
export const pushSubscriptionBody = z.object({
  endpoint: z.string().max(2000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
  preview: z.enum(NOTIFICATION_PREVIEWS),
});

/** `PUT /api/me/notify-default`: what conversations notify about unless set on their own (v53). */
export const notifyDefaultBody = z.object({
  level: z.enum(NOTIFY_LEVELS),
});

/**
 * `PUT /api/me/notify-email`: whether this account is mailed about direct
 * messages and mentions it has not read while away (item 37).
 */
export const notifyEmailBody = z.object({
  on: z.boolean(),
});

/** A time of day, "HH:MM" on a 24-hour clock. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * `PUT /api/me/notify-schedule`: the hours this account allows notifications
 * (K12), seven days from Sunday, or null for always.
 */
export const notifyScheduleBody = z.object({
  schedule: z
    .object({
      kind: z.enum(["every-day", "weekdays", "custom"] satisfies NotifyScheduleKind[]),
      days: z.array(z.object({ from: clockTime, to: clockTime }).nullable()).length(7),
      onUntil: z.number().int().nullable().optional(),
    })
    .refine((s) => s.days.some((day) => day !== null), {
      error: "a schedule allows notifications on at least one day",
    })
    .nullable(),
});

/**
 * `PUT /api/me/keywords`: this account's whole list of keywords (K11). The
 * server trims them and drops repeats; one with no letter or digit is refused.
 */
export const keywordsBody = z.object({
  keywords: z.array(z.string().max(KEYWORD_LENGTH_MAX)).max(KEYWORDS_MAX),
});

/**
 * `GET /api/me/unread`: what waits in this workspace, for a device showing
 * another one, to mark it on its list of workspaces.
 */
export interface UnreadSummary {
  /** Unread mentions, as the badge beside the workspace counts them. */
  mentions: number;
  /** Whether any conversation not muted has something unread. */
  unread: boolean;
}

/** A sidebar section's name: no control characters, 1 to 80 characters once trimmed (E8). */
export const sidebarSectionNameSchema = z
  .string()
  .refine((value) => !/\p{Cc}/u.test(value), "no control characters")
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(SIDEBAR_SECTION_NAME_MAX));
export const sidebarSectionBody = z.object({ name: sidebarSectionNameSchema });
/** Every one of the account's sections, in the order to keep them. */
export const sidebarSectionOrderBody = z.object({
  ids: z.array(idSchema).max(SIDEBAR_SECTIONS_MAX),
});

export const savedMessagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  // Save time plus message ID makes equal-timestamp saves deterministic.
  cursor: z
    .string()
    .regex(/^\d{1,15}:[0-9A-HJKMNP-TV-Z]{26}$/)
    .optional(),
});

export const pinnedMessagesQuery = savedMessagesQuery;
/**
 * The file browser's page (E7): newest shared first, narrowed by kind, by who
 * shared it, by conversation and by words in its name. The cursor is the last
 * file's message and file ids.
 */
export const sharedFilesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z
    .string()
    .regex(new RegExp(`^${PAGE_ID_CHARS}:${PAGE_ID_CHARS}$`))
    .optional(),
  kind: z.enum(FILE_KINDS).optional(),
  userId: idSchema.optional(),
  channelId: idSchema.optional(),
  q: z.string().trim().max(SEARCH_WORDS_MAX).optional(),
});
/**
 * An upload's `voice` form field, as JSON, sent before the file: it marks an
 * audio file as a voice message, with its length and waveform (K20).
 */
export const voiceNoteField = z
  .object({
    durationMs: z.number().int().min(1).max(VOICE_MAX_MS),
    waveform: z.array(z.number().int().min(0).max(100)).length(VOICE_WAVEFORM_POINTS),
  })
  .strict();
export const followedThreadsQuery = savedMessagesQuery.extend({
  unreadOnly: z.enum(["true", "false"]).default("false"),
});
export const threadFollowBody = z.object({ following: z.boolean() });
export const threadMuteBody = z.object({ muted: z.boolean() });
/** What a voter chooses in a poll, by option place; none takes their vote back (E6). */
export const pollVotesBody = z.object({
  choices: z
    .array(
      z
        .number()
        .int()
        .min(0)
        .max(POLL_OPTIONS_MAX - 1),
    )
    .max(POLL_OPTIONS_MAX),
});
/** When to be reminded about a message, in epoch ms (E4). */
export const reminderBody = z.object({ at: z.number().int().positive() });
export const threadReadBody = z.object({ seq: z.number().int().nonnegative() });
/**
 * The message to leave unread. Everything from it onwards becomes unread, so
 * seq 0 has no meaning here — there is nothing before it to stay read.
 */
export const markUnreadBody = z.object({ seq: z.number().int().positive() });

export const createChannelBody = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("public"),
    name: z.string().trim().min(1).max(CHANNEL_NAME_MAX),
    topic: z.string().max(CHANNEL_TOPIC_MAX).optional(),
    description: z.string().max(CHANNEL_DESCRIPTION_MAX).optional(),
  }),
  z.object({
    type: z.literal("private"),
    name: z.string().trim().min(1).max(CHANNEL_NAME_MAX),
    topic: z.string().max(CHANNEL_TOPIC_MAX).optional(),
    description: z.string().max(CHANNEL_DESCRIPTION_MAX).optional(),
    memberIds: z.array(z.string()).optional(),
  }),
  z.object({
    type: z.literal("dm"),
    memberIds: z.array(z.string()).length(1),
  }),
  z.object({
    type: z.literal("group_dm"),
    memberIds: z.array(z.string()).min(2).max(GROUP_DM_OTHERS_MAX),
  }),
]);

export const updateChannelBody = z.object({
  name: z.string().trim().min(1).max(CHANNEL_NAME_MAX).optional(),
  topic: z.string().max(CHANNEL_TOPIC_MAX).optional(),
  description: z.string().max(CHANNEL_DESCRIPTION_MAX).optional(),
  archived: z.boolean().optional(),
  /** Makes it an announcement channel, or opens it to everyone again (K23). */
  whoCanPost: z.enum(["everyone", "managers"]).optional(),
  /**
   * The user groups whose people also post while only managers do (K33); it
   * replaces the whole list. Cleared when everyone may post again.
   */
  postGroups: z.array(idSchema).max(USER_GROUPS_PER_RULE_MAX).optional(),
  /** Seconds between one person's messages, one of SLOWMODE_CHOICES; 0 turns it off (K24). */
  slowmodeSeconds: z.literal(SLOWMODE_CHOICES).optional(),
});

/**
 * Timing someone out for an hour, a day or a week, with a reason for them to
 * read, or ending it early with 0 (K24).
 */
export const timeOutBody = z.object({
  seconds: z.literal([0, ...TIMEOUT_CHOICES]),
  reason: z.string().trim().max(TIMEOUT_REASON_MAX).optional(),
});

export const channelManagerBody = z.object({ manager: z.boolean() });

export const inviteMemberBody = z.object({ userId: idSchema });

/** A picture asked for by its version, which may then be kept for good. */
export const workspaceIconQuery = z.object({ v: z.string().max(64).optional() });
export const avatarQuery = workspaceIconQuery;

/** A one-time ticket standing in for the session, on a browser's navigation. */
export const downloadQuery = z.object({ download: z.string().max(128).optional() });

/** A file's ticket: `download` saves it once; `media` plays a video in place, many times. */
export const fileQuery = downloadQuery.extend({ media: z.string().max(128).optional() });

/** An address on a GIF provider's servers, as a search result gave it. */
const gifAddress = z
  .string()
  .max(2048)
  .refine((value) => /^https?:\/\//i.test(value) && URL.canParse(value), "a web address");

/** A GIF as a person sends it (K21); the server checks it came from the workspace's provider. */
export const gifChoice = z.object({
  provider: z.enum(GIF_PROVIDERS),
  id: z.string().min(1).max(128),
  title: z.string().max(200),
  url: gifAddress,
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
});

export const sendMessageBody = z
  .object({
    text: z.string().max(MESSAGE_TEXT_MAX),
    threadRootId: z.string().optional(),
    nonce: z.string().max(64).optional(),
    /** Ids from POST /api/channels/:id/files, attached to this message. */
    fileIds: z.array(z.string()).max(10).optional(),
    /** For a reply: show it in the channel's own timeline as well. */
    alsoSendToChannel: z.boolean().optional(),
    /** The message this one answers in place, from the same conversation. */
    replyToId: z.string().max(64).optional(),
    /** Whether that message's author is notified, as Discord does by default. */
    replyPing: z.boolean().optional(),
    /** A message to pass on under this one's words, from anywhere the sender can read. */
    forwardFrom: z.string().max(64).optional(),
    /** A GIF from the workspace's GIF search (K21), shown under any words. */
    gif: gifChoice.optional(),
    /** Makes the message a poll, its words the question (E6). */
    poll: z
      .object({
        options: z
          .array(z.string().trim().min(1).max(POLL_OPTION_MAX))
          .min(POLL_OPTIONS_MIN)
          .max(POLL_OPTIONS_MAX)
          .refine(
            (options) => new Set(options.map((o) => o.toLowerCase())).size === options.length,
            "each choice must be different",
          ),
        multiple: z.boolean().default(false),
        anonymous: z.boolean().default(false),
      })
      .optional(),
  })
  .refine(
    (b) =>
      b.text.trim().length > 0 ||
      (b.fileIds?.length ?? 0) > 0 ||
      b.forwardFrom !== undefined ||
      b.gif !== undefined,
    { error: "message must have text or files" },
  )
  // A GIF is a message of its own: with words, but not with files, a poll or a forward.
  .refine(
    (b) => !b.gif || ((b.fileIds?.length ?? 0) === 0 && !b.poll && b.forwardFrom === undefined),
    { error: "a GIF goes with words only" },
  )
  // A poll's words are its question: there, and short enough to read as one.
  .refine(
    (b) => !b.poll || (b.text.trim().length > 0 && b.text.trim().length <= POLL_QUESTION_MAX),
    { error: `a poll needs a question of up to ${POLL_QUESTION_MAX} characters` },
  );

/** A calendar day as "YYYY-MM-DD". */
const calendarDay = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);

/** How a scheduled message repeats (K14): each kind with the one part it needs. */
export const repeatRule = z
  .object({
    every: z.enum(["day", "weekday", "week", "month"]),
    weekday: z.number().int().min(0).max(6).optional(),
    monthDay: z.number().int().min(1).max(31).optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timeZone: z
      .string()
      .max(64)
      .refine((zone) => isTimeZone(zone), "an IANA time zone")
      .transform((zone) => currentZoneName(zone)),
    until: calendarDay.nullable(),
  })
  .refine((r) => (r.every === "week") === (r.weekday !== undefined), {
    error: "a weekly repeat names its weekday, and no other does",
  })
  .refine((r) => (r.every === "month") === (r.monthDay !== undefined), {
    error: "a monthly repeat names its date, and no other does",
  });

export const scheduleMessageBody = z
  .object({
    text: z.string().max(MESSAGE_TEXT_MAX),
    /** Stable identity for retrying this exact scheduling request. */
    nonce: z.string().min(1).max(64).optional(),
    /** Epoch ms; must be in the future. With `repeat`, the first send is the rule's first time from here. */
    sendAt: z.number().int().positive(),
    threadRootId: z.string().optional(),
    /** A reply that is also to be shown in the channel. Ignored without a thread. */
    alsoSendToChannel: z.boolean().optional(),
    fileIds: z.array(z.string()).max(10).optional(),
    /** Sends it again after each send, by this rule (K14). Text only: files go with one message. */
    repeat: repeatRule.optional(),
  })
  .refine((b) => b.text.trim().length > 0 || (b.fileIds?.length ?? 0) > 0, {
    error: "message must have text or files",
  });

/** Moves a held or failed message back into the queue. A past time sends it now. */
export const rescheduleBody = z.object({
  sendAt: z.number().int().positive(),
});

export const editScheduledBody = z.object({
  text: z.string().max(MESSAGE_TEXT_MAX),
  /** The text the author started editing; prevents overwriting another edit. */
  expectedText: z.string().max(MESSAGE_TEXT_MAX),
});

const appScopes = z.array(z.enum(APP_SCOPES)).max(APP_SCOPES.length);

export const createAppBody = z.object({
  name: z.string().min(1).max(60),
  /** What it may do (E18c). */
  scopes: appScopes,
});

/** Replaces what an app may do. */
export const appScopesBody = z.object({ scopes: appScopes });

export const createWebhookBody = z.object({
  channelId: z.string(),
});

/**
 * An address the server itself will call. Only http(s), and never with inline
 * credentials — those would be handed to whatever the host resolves to.
 */
export const integrationUrl = z
  .url()
  .max(500)
  .refine((u) => {
    try {
      const parsed = new URL(u);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        !parsed.username &&
        !parsed.password
      );
    } catch {
      return false;
    }
  }, "must be an http(s) URL without embedded credentials");

export const createCommandBody = z.object({
  /** With or without the leading slash; the server stores it without. */
  command: z
    .string()
    .min(1)
    .max(32)
    .transform((c) => c.replace(/^\//, "").toLowerCase())
    .refine((c) => COMMAND_NAME.test(c), "letters, digits, _ and - only"),
  /** Needed for an app sent things by URL; an app on Socket Mode has none. */
  url: integrationUrl.optional(),
  description: z.string().max(160).optional(),
  usageHint: z.string().max(80).optional(),
});

export const createSubscriptionBody = z.object({
  /** Needed for an app sent things by URL; an app on Socket Mode has none. */
  url: integrationUrl.optional(),
  /** Native event type names; omit or leave empty for everything. */
  eventTypes: z.array(appEventType).max(20).optional(),
});

export const appReceiveBody = z.object({ receive: z.enum(APP_RECEIVE) });

/** Empty clears it, which leaves the app's buttons inert. */
export const interactivityBody = z.object({
  url: z.union([integrationUrl, z.literal("")]),
});

export const messageActionBody = z.object({
  actionId: z.string().min(1).max(255),
});

/**
 * What someone typed into a modal: block id -> action id -> value, or a list
 * of values for the kinds that take several. Bounded because it is echoed to
 * the app, and an app should not be handed a megabyte because a field had no
 * maxlength.
 */
export const viewSubmitBody = z.object({
  values: z.record(
    z.string().max(255),
    z.record(
      z.string().max(255),
      z.union([z.string().max(3000), z.array(z.string().max(3000)).max(100)]),
    ),
  ),
});

/** What an admin is changing about someone. Both are optional; at least one is required. */
export const adminUserBody = z
  .object({
    role: z.enum(["member", "admin"]).optional(),
    deactivated: z.boolean().optional(),
    /** Whether a member may create invite codes. Owners and admins always can. */
    canInvite: z.boolean().optional(),
  })
  .refine((b) => b.role !== undefined || b.deactivated !== undefined || b.canInvite !== undefined, {
    error: "nothing to change",
  });

export const runCommandBody = z.object({
  /** The whole line the user typed, leading slash included. */
  text: z.string().min(1).max(4000),
  threadRootId: z.string().optional(),
});

export const editMessageBody = z.object({
  text: z.string().min(1).max(MESSAGE_TEXT_MAX),
  /**
   * The words the author is replacing, as their client last had them. A
   * message changed since is refused rather than overwritten.
   */
  expectedText: z.string().max(MESSAGE_TEXT_MAX),
});

export const markReadBody = z.object({
  seq: z.number().int().nonnegative(),
});

/** The longest a workspace's name may be, once trimmed. */
export const WORKSPACE_NAME_MAX = 80;

/**
 * A workspace's name: 1 to 80 characters once trimmed, and no control
 * characters anywhere in it. Its host and its admins are held to this one rule.
 */
export const workspaceNameSchema = z
  .string()
  .refine((value) => !/\p{Cc}/u.test(value), "no control characters")
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(WORKSPACE_NAME_MAX));

export const workspaceNameBody = z.object({ name: workspaceNameSchema });

export const linkPreviewsBody = z.object({ enabled: z.boolean() });

/**
 * Workspace settings → Experimental: the features named are turned on or
 * off, the rest left as they are.
 */
export const experimentalBody = z.object({ fasterWrites: z.boolean().optional() });

/**
 * Workspace settings → GIFs (K21). A key, when given, replaces the one kept
 * for that provider; an empty one removes it. Left out, the kept one stays.
 */
export const gifSettingsBody = z.object({
  provider: z.enum(GIF_PROVIDERS).nullable(),
  key: z.string().trim().max(GIF_KEY_MAX).optional(),
  address: z.string().trim().max(GIF_ADDRESS_MAX).optional(),
  rating: z.enum(GIF_RATINGS),
  loading: z.enum(GIF_LOADING),
  /** Where GIPHY and KLIPY are searched (K21b); left out, the kept choice stays. */
  searches: z.enum(GIF_SEARCHES).optional(),
});

/** One search with these settings, before or after saving; with no key, the kept one. */
export const gifTestBody = z.object({
  provider: z.enum(GIF_PROVIDERS),
  key: z.string().trim().max(GIF_KEY_MAX).optional(),
  address: z.string().trim().max(GIF_ADDRESS_MAX).optional(),
  rating: z.enum(GIF_RATINGS),
  /** Where GIPHY or KLIPY would be searched, so the test runs from there (K21b). */
  searches: z.enum(GIF_SEARCHES).optional(),
});

/**
 * Workspace settings → AI (K30). A key, when given, replaces the kept one; an
 * empty one removes it. Left out, the kept one stays.
 */
export const aiSettingsBody = z.object({
  enabled: z.boolean(),
  address: z.string().trim().max(AI_ADDRESS_MAX).optional(),
  model: z.string().trim().max(AI_MODEL_MAX),
  key: z.string().trim().max(AI_KEY_MAX).optional(),
  summaries: z.boolean(),
  translation: z.boolean(),
  /** Call notes (K30b); left out, they stay as they are. An empty address turns notes off. */
  transcriptionAddress: z.string().trim().max(AI_ADDRESS_MAX).optional(),
  transcriptionModel: z.string().trim().max(AI_MODEL_MAX).optional(),
});

/** One small request with these settings, before or after saving; with no key, the kept one. */
export const aiTestBody = z.object({
  address: z.string().trim().max(AI_ADDRESS_MAX),
  model: z.string().trim().min(1).max(AI_MODEL_MAX),
  key: z.string().trim().max(AI_KEY_MAX).optional(),
});

/** A language to answer in, as a BCP 47 tag such as `en` or `pt-BR`. */
const languageTag = z
  .string()
  .max(35)
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/);

/**
 * What to summarise (K30): a thread, or a conversation's messages after a
 * read mark, or, with neither, its recent ones.
 */
export const aiSummaryBody = z.object({
  channelId: idSchema,
  threadRootId: idSchema.optional(),
  /** Messages others wrote after this event seq: what the reader had not read. */
  afterSeq: z.number().int().min(0).optional(),
  language: languageTag,
});

/** One message to translate into the reader's language (K30). */
export const aiTranslateBody = z.object({ messageId: idSchema, language: languageTag });

/**
 * A piece of one person's own microphone while a call takes notes (K30b):
 * WebM or Ogg with Opus, base64, and when it began.
 */
export const notesAudioBody = z.object({
  audio: z
    .string()
    .min(1)
    .max(Math.ceil((AI_NOTES_CHUNK_MAX_BYTES * 4) / 3) + 4)
    .regex(/^[A-Za-z0-9+/]+=*$/),
  mime: z.enum(["audio/webm", "audio/ogg"]),
  startedAt: z.number().int().nonnegative(),
});

/** `GET /api/gifs`: words to search for, none for what is popular, and where a page starts. */
export const gifSearchQuery = z.object({
  q: z.string().trim().max(GIF_QUERY_MAX).optional(),
  pos: z.string().max(200).optional(),
});

/** `GET /api/gifs/media`: a picture from a search result, through this server. */
export const gifMediaQuery = z.object({ url: gifAddress });

export const accessPolicyBody = z.object({
  accessPolicy: z.enum(ACCESS_POLICIES),
});

/**
 * The image types a workspace icon may be. No SVG: it can carry script, and
 * an icon is shown to everyone, signed in or not.
 */
export const WORKSPACE_ICON_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type WorkspaceIconType = (typeof WORKSPACE_ICON_TYPES)[number];

/**
 * The most bytes a workspace icon may have. Clients crop and scale a picture
 * to `WORKSPACE_ICON_PIXELS` square first, which leaves room to spare.
 */
export const WORKSPACE_ICON_MAX_BYTES = 256 * 1024;

/** How many pixels square a client makes an icon before sending it. */
export const WORKSPACE_ICON_PIXELS = 256;

/**
 * The image types a custom emoji may be (J12). GIF, since emoji move; no
 * SVG, which can carry script; no JPEG, which has no transparency.
 */
export const CUSTOM_EMOJI_TYPES = ["image/png", "image/gif", "image/webp"] as const;
export type CustomEmojiType = (typeof CUSTOM_EMOJI_TYPES)[number];
/** The most bytes a custom emoji's picture may have. */
export const CUSTOM_EMOJI_MAX_BYTES = 256 * 1024;
/** The most pixels either side of a custom emoji's picture may have. */
export const CUSTOM_EMOJI_MAX_SIDE = 256;
/** The most custom emoji a workspace holds. */
export const CUSTOM_EMOJI_LIMIT = 1000;

/** Which custom emoji to add: its name, since the body is the picture itself. */
export const addCustomEmojiQuery = z.object({ name: z.string().max(64) });

export const emojiAddingBody = z.object({ adminsOnly: z.boolean() });

/**
 * Who may do each thing the workspace can keep to its owner and admins (K23),
 * or to them and the people of some user groups (K33); any left out stay.
 */
const permissionHolders = z.union([
  z.enum(["everyone", "admins"]),
  z.object({ groups: z.array(idSchema).max(USER_GROUPS_PER_RULE_MAX) }),
]);
export const workspacePermissionsBody = z.object({
  createPublicChannels: permissionHolders.optional(),
  createPrivateChannels: permissionHolders.optional(),
  notifyChannel: permissionHolders.optional(),
  invitePeople: permissionHolders.optional(),
});

/**
 * `PUT /api/admin/workspace/message-rules` (K25): the whole set of rules.
 * Words are trimmed, and blank ones dropped, by the server.
 */
export const messageRulesBody = z.object({
  words: z.array(z.string().max(MESSAGE_RULE_WORD_MAX)).max(MESSAGE_RULE_WORDS_MAX),
  wordAction: z.enum(["block", "flag"]),
  linksFromMembersOnly: z.boolean(),
  maxMentions: z.number().int().min(1).max(MESSAGE_RULE_MENTIONS_MAX).nullable(),
  appsFollowRules: z.boolean(),
});

/** `PUT /api/admin/workspace/welcome` (K26): words kept while it is off, and needed to turn it on. */
export const welcomeMessageBody = z.object({
  enabled: z.boolean(),
  text: z.string().max(MESSAGE_TEXT_MAX),
});

/** `PUT /api/me/getting-started` (K26): whether this account is done with Getting started. */
export const gettingStartedBody = z.object({ done: z.boolean() });

/**
 * The handles nobody and no group may have (J13): `@here`, `@channel` and
 * `@everyone` already mean the whole room.
 */
export const RESERVED_HANDLES: readonly string[] = ["here", "channel", "everyone"];

/** The most people one user group holds. */
export const USER_GROUP_MAX_MEMBERS = 1000;

const groupMemberIds = z.array(idSchema).max(USER_GROUP_MAX_MEMBERS);
const groupChannelIds = z.array(idSchema).max(USER_GROUP_CHANNELS_MAX);

export const createUserGroupBody = z.object({
  handle: handleSchema,
  name: z.string().trim().min(1).max(USER_GROUP_NAME_MAX),
  description: z.string().trim().max(USER_GROUP_DESCRIPTION_MAX).default(""),
  memberIds: groupMemberIds.default([]),
  /** Its colour (K33), or none. */
  color: z.enum(GROUP_COLORS).nullable().default(null),
  /** Its default channels (K33): people added to it join them. */
  channelIds: groupChannelIds.default([]),
});

/** What to change; `memberIds` replaces the whole list. */
export const updateUserGroupBody = z.object({
  handle: handleSchema.optional(),
  name: z.string().trim().min(1).max(USER_GROUP_NAME_MAX).optional(),
  description: z.string().trim().max(USER_GROUP_DESCRIPTION_MAX).optional(),
  memberIds: groupMemberIds.optional(),
  /** Its colour (K33); null takes it away. */
  color: z.enum(GROUP_COLORS).nullable().optional(),
  /** Its default channels (K33), replacing the whole list. */
  channelIds: groupChannelIds.optional(),
});

/** A channel to share with another workspace (K32). */
export const shareChannelBody = z.object({ channelId: idSchema });

/** A share code from another workspace, and what to call this side's copy (K32). */
export const acceptSharedChannelBody = z.object({
  code: z.string().trim().min(1).max(4000),
  name: z.string().trim().min(1).max(CHANNEL_NAME_MAX),
  type: z.enum(["public", "private"]),
});

export const auditQuery = z.object({
  before: z.string().max(40).optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
});

export const createInviteBody = z.object({
  expiresInHours: z
    .number()
    .int()
    .positive()
    .max(24 * 365)
    .optional(),
  maxUses: z.number().int().positive().max(1000).optional(),
});

export const messageHistoryQuery = z.object({
  /** Return messages with id < before (exclusive), newest first. */
  before: z.string().optional(),
  limit: z.coerce.number().int().positive().max(200).default(50),
  threadRootId: z.string().optional(),
});

export const searchQuery = z.object({
  q: z.string().max(SEARCH_WORDS_MAX).default(""),
  limit: z.coerce.number().int().positive().max(100).default(30),
  /** The last page's `nextCursor`. By relevance it holds the last result's score as well. */
  cursor: z.string().min(1).max(300).optional(),
  channelId: z.string().min(1).max(100).optional(),
  /**
   * `relevant` puts messages with every word first, best match first, then
   * those with some of the words. Without words to match it is `newest`.
   */
  sort: z.enum(SEARCH_SORTS).default("newest"),
  /** The reader's IANA time zone, whose calendar days `before:` and `after:` name. */
  tz: z.string().min(1).max(64),
});

export const activityQuery = z.object({
  mode: z.enum(["unread", "mentions", "threads"]).default("unread"),
  cursor: z.string().min(1).max(100).optional(),
  limit: z.coerce.number().int().positive().max(100).default(30),
});

/**
 * A page of Activity's Reactions tab. The cursor is the last entry's
 * `at.messageId.emoji`, as the server gave it.
 */
export const reactionActivityQuery = z.object({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().positive().max(50).default(30),
});

/** How far this account has seen the reactions to its messages: `upTo`, or now. */
export const seeReactionsBody = z.object({
  upTo: z.number().int().nonnegative().optional(),
});

/** The notes that someone removed this account from channels, read and cleared. */
export const readRemovalsBody = z.object({
  ids: z.array(z.string().min(1).max(100)).min(1).max(200),
});

export const threadHistoryQuery = z
  .object({
    before: z.string().min(1).optional(),
    after: z.string().min(1).optional(),
    around: z.string().min(1).optional(),
    limit: z.coerce.number().int().positive().max(100).default(50),
  })
  .refine(
    (query) => [query.before, query.after, query.around].filter(Boolean).length <= 1,
    "Choose one history cursor",
  );

export type RegisterBody = z.infer<typeof registerBody>;
export type UpdateMeBody = z.infer<typeof updateMeBody>;
export type CreateChannelBody = z.infer<typeof createChannelBody>;
export type UpdateChannelBody = z.infer<typeof updateChannelBody>;
export type CreateUserGroupBody = z.input<typeof createUserGroupBody>;
export type UpdateUserGroupBody = z.infer<typeof updateUserGroupBody>;
export type ShareChannelBody = z.infer<typeof shareChannelBody>;
export type AcceptSharedChannelBody = z.infer<typeof acceptSharedChannelBody>;
export type SendMessageBody = z.input<typeof sendMessageBody>;
export type GifSettingsBody = z.input<typeof gifSettingsBody>;
export type GifTestBody = z.input<typeof gifTestBody>;
export type AiSettingsBody = z.input<typeof aiSettingsBody>;
export type ExperimentalBody = z.infer<typeof experimentalBody>;
export type AiTestBody = z.input<typeof aiTestBody>;
export type AiSummaryBody = z.input<typeof aiSummaryBody>;
export type AiTranslateBody = z.input<typeof aiTranslateBody>;
export type NotesAudioBody = z.infer<typeof notesAudioBody>;
export type CreateInviteBody = z.infer<typeof createInviteBody>;
export type ChannelPrefsBody = z.infer<typeof channelPrefsBody>;
export type PushSubscriptionBody = z.infer<typeof pushSubscriptionBody>;
export type ScheduleMessageBody = z.infer<typeof scheduleMessageBody>;
export type EditScheduledBody = z.infer<typeof editScheduledBody>;
export type CreateCommandBody = z.infer<typeof createCommandBody>;
export type CreateSubscriptionBody = z.infer<typeof createSubscriptionBody>;
