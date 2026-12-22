import {
  firstRepeat,
  mayPostGif,
  mayPostPoll,
  MESSAGE_TEXT_MAX,
  type App,
  type AppScope,
  type CallNotice,
  type Channel,
  type EventEnvelope,
  type ID,
  type Message,
  type MessageAction,
  type MessageGif,
  type RepeatRule,
  type ScheduledMessage,
  type WorkspaceEvent,
} from "@ownbase/protocol";
import { hashToken } from "../auth.js";
import { HttpError } from "../httpError.js";
import type { Limits } from "../limits.js";
import type { Store } from "../store.js";
import { auditingRuleRefusals, checkMessageContent } from "./contentRules.js";
import { checkPostingRules } from "./postingRules.js";

/**
 * Who a message is from, which decides the rules it meets. Every way into a
 * conversation names one: the app's own composer and built-in commands post
 * as a person; Slack's chat.postMessage as an app's bot, by its token; an
 * incoming webhook as its app's bot, for whoever holds its url; and an app's
 * answer to a command or a button as its bot, through what that person did;
 * and the welcome a new member is sent as the workspace's own account (K26);
 * and a message from the other workspace of a shared channel, as its
 * author's copy here (K32), already held to that workspace's own rules.
 */
export type Poster =
  | { kind: "person"; userId: ID }
  | { kind: "remote"; userId: ID }
  | { kind: "bot"; app: App }
  | { kind: "webhook"; app: App; webhookId: ID }
  | { kind: "appReply"; botUserId: ID }
  | { kind: "workspace"; botUserId: ID };

export interface PostInput {
  poster: Poster;
  channelId: ID;
  text: string;
  threadRootId: ID | null;
  nonce: string | null;
  fileIds: ID[];
  actions?: MessageAction[];
  /** For a reply: show it in the channel's own timeline as well. */
  broadcast?: boolean;
  /** The message this one answers in place, in the same conversation. */
  replyToId?: ID | null;
  /** Notify that message's author. */
  replyPing?: boolean;
  /** A message to pass on under this one, from anywhere the sender can read. */
  forwardFromId?: ID | null;
  /** Makes it a poll, its words the question (E6). */
  poll?: { options: string[]; multiple: boolean; anonymous: boolean } | null;
  /** A GIF from the workspace's GIF search (K21), already checked against its provider. */
  gif?: MessageGif | null;
  /** Delivers this queue row, marked sent in the same transaction as the message. */
  scheduledId?: ID;
  /** Makes it the server's note about a call (E10); never from a request. */
  call?: CallNotice;
}

export interface ScheduleInput {
  userId: ID;
  channelId: ID;
  text: string;
  threadRootId: ID | null;
  fileIds: ID[];
  sendAt: number;
  broadcast: boolean;
  nonce: string | null;
  /** Sends it again after each send, by this rule. */
  repeat?: RepeatRule | null;
}

/** A refusal that names the scope the app's token would need, as Slack's does. */
export class ScopeNeeded extends HttpError {
  constructor(
    code: "missing_scope" | "not_in_channel",
    readonly needed: AppScope,
  ) {
    super(403, code);
  }
}

/** The words of a message, posted or rewritten by an app, fit within the limit. */
export function requireMessageText(text: string): void {
  if (text.length > MESSAGE_TEXT_MAX)
    throw new HttpError(
      400,
      "msg_too_long",
      `A message can be at most ${MESSAGE_TEXT_MAX.toLocaleString("en-US")} characters.`,
    );
}

export interface PostingDeps {
  store: Store;
  /** Runs `work` in one transaction and publishes the events it records once committed. */
  mutate<T>(work: (record: (event: WorkspaceEvent) => EventEnvelope) => T): T;
  /** Spends one unit of a limit, or throws the 429 that says when to come back. */
  ration(name: keyof Limits, key: string): void;
  queuePreviews(message: Message): void;
}

/** How many scheduled messages may wait: for one account, and in the workspace. */
export interface QueueLimits {
  perAccount: number;
  perWorkspace: number;
}

export interface Posting {
  /** Posts a message from anyone, under every rule a message meets, and fans it out. */
  post(input: PostInput): Message;
  /** Queues a message for later, refusing now what sending would refuse then, and past `limits`. */
  schedule(
    input: ScheduleInput,
    limits: QueueLimits,
  ): { scheduled: ScheduledMessage; replayed: boolean };
}

const userIdOf = (poster: Poster): ID =>
  poster.kind === "person" || poster.kind === "remote"
    ? poster.userId
    : poster.kind === "appReply" || poster.kind === "workspace"
      ? poster.botUserId
      : poster.app.botUserId;

export function createPosting({ store, mutate, ration, queuePreviews }: PostingDeps): Posting {
  /**
   * The budget a post spends: the account's or bot's, not its address's, so a
   * whole office behind one address does not share one person's allowance.
   * A webhook has one of its own: whoever holds its url posts with no account
   * behind them, so it neither spends a person's nor starves the app's other
   * webhooks.
   */
  const spend = (poster: Poster): void => {
    if (poster.kind === "webhook") ration("hook", poster.webhookId);
    else ration("post", userIdOf(poster));
  };

  /** Where the poster may write: the conversation, or why not. */
  const writableChannel = (poster: Poster, channelId: ID): Channel => {
    const userId = userIdOf(poster);
    const channel = store.channels.get(channelId);
    if (!channel) throw new HttpError(404, "channel_not_found");
    if (poster.kind === "person" && !store.canAccess(channel.id, userId))
      throw new HttpError(404, "channel_not_found");
    if (store.people.get(userId)?.deactivated) throw new HttpError(403, "account_deactivated");
    if (channel.archived) throw new HttpError(400, "channel_archived");
    // An app's bot posts where it was added. A public channel it was never
    // added to takes Slack's chat:write.public through the Web API; a webhook
    // or an answer to someone there is posting where it was asked to.
    // The workspace's own account speaks for the server, never for a request:
    // call notes (K30b) go to the call's conversation, whoever its members are.
    if (
      poster.kind !== "person" &&
      poster.kind !== "workspace" &&
      !store.channels.isMember(channel.id, userId)
    ) {
      if (channel.type !== "public") throw new HttpError(403, "not_in_channel");
      if (poster.kind === "bot" && !poster.app.scopes.includes("chat:write.public"))
        throw new ScopeNeeded("not_in_channel", "chat:write.public");
    }
    return channel;
  };

  /**
   * `mutate`, counting a refusal by the workspace's message rules (K25) in the
   * audit history once the change it refused has rolled back.
   */
  const mutateAudited = <T>(
    who: { userId: ID; channelId: ID },
    work: (record: (event: WorkspaceEvent) => EventEnvelope) => T,
  ): T => auditingRuleRefusals(store, who, () => mutate(work));

  const requireThreadRoot = (channel: Channel, threadRootId: ID | null): void => {
    if (!threadRootId) return;
    const root = store.messages.get(threadRootId);
    if (!root || root.channelId !== channel.id || root.threadRootId)
      throw new HttpError(400, "bad_thread_root");
  };

  const requireText = (text: string, carriesMore: boolean): void => {
    requireMessageText(text);
    if (!text.trim() && !carriesMore) throw new HttpError(400, "empty_message");
  };

  /**
   * What the poster may not post at all, whatever the conversation: a guest
   * makes no polls and sends no GIFs, as with uploads; and a message has
   * words, or files, a forward or a GIF to carry instead.
   */
  const validateInput = (userId: ID, input: PostInput): void => {
    const role = store.people.get(userId)?.role;
    if (input.poll && !mayPostPoll(role))
      throw new HttpError(
        403,
        "guest_not_allowed",
        "Guests cannot make polls. Create an account to make one.",
      );
    if (input.gif && !mayPostGif(role))
      throw new HttpError(
        403,
        "guest_not_allowed",
        "Guests cannot send GIFs. Create an account to send one.",
      );
    requireText(input.text, input.fileIds.length > 0 || !!input.forwardFromId || !!input.gif);
  };

  /** What a retry with the same nonce must ask for again to get the same message back. */
  const requestHashOf = (input: PostInput): string =>
    hashToken(
      JSON.stringify([
        input.channelId,
        input.text,
        input.threadRootId,
        input.broadcast ?? false,
        [...input.fileIds].sort(),
        // Absent unless it answers something, so a request recorded before still matches.
        ...(input.replyToId ? [input.replyToId, input.replyPing ?? false] : []),
        ...(input.forwardFromId ? [{ forward: input.forwardFromId }] : []),
        ...(input.poll ? [{ poll: input.poll }] : []),
        ...(input.gif ? [{ gif: input.gif.url }] : []),
      ]),
    );

  /**
   * The message an earlier request with this nonce posted, for a retry, or
   * null to post it now. Refuses a nonce used for something else, or for a
   * message since removed.
   */
  const replayByNonce = (userId: ID, input: PostInput, requestHash: string): Message | null => {
    if (input.nonce === null) return null;
    const previous = store.messages.request(userId, input.nonce);
    if (previous) {
      const existing = store.messages.get(previous.messageId);
      if (!existing) throw new HttpError(409, "message_deleted");
      if (
        (previous.requestHash !== null && previous.requestHash !== requestHash) ||
        existing.channelId !== input.channelId ||
        existing.threadRootId !== input.threadRootId
      ) {
        throw new HttpError(409, "nonce_conflict");
      }
      return existing;
    }
    // Posted once, then removed with the workspace's older history.
    if (store.messages.requestPurged(userId, input.nonce))
      throw new HttpError(
        409,
        "message_deleted",
        "This was already sent, and has since been removed with older messages.",
      );
    return null;
  };

  /**
   * The workspace's rules for who posts where (K23) and what a message may
   * say (K25): refuses, or returns why to flag it for an admin, or null. A
   * call's note is the server's, and the other workspace of a shared channel
   * held its own people to its own rules (K32).
   */
  const checkRules = (
    poster: Poster,
    userId: ID,
    channel: Channel,
    input: PostInput,
  ): string | null => {
    if (input.call || poster.kind === "remote") return null;
    checkPostingRules(store, {
      poster,
      userId,
      channel,
      inThread: input.threadRootId !== null,
      threadRootId: input.threadRootId,
      alsoToChannel: input.broadcast ?? false,
      text: input.text,
      when: input.scheduledId ? "scheduled" : "now",
    });
    return checkMessageContent(store, {
      poster,
      userId,
      text: input.poll ? [input.text, ...input.poll.options].join("\n") : input.text,
    });
  };

  /** Where a poll may go, and what it may carry. */
  const requirePollFits = (channel: Channel, input: PostInput): void => {
    if (!input.poll) return;
    // The other workspace of a shared channel would see only its words (K32).
    if (channel.sharing && !channel.sharing.ended)
      throw new HttpError(
        400,
        "bad_poll",
        "Polls aren't available in channels shared with another workspace yet.",
      );
    // A poll is a question and its choices; files or a forward would be a second message.
    if (input.fileIds.length > 0 || input.forwardFromId)
      throw new HttpError(400, "bad_poll", "A poll cannot carry files or a forwarded message.");
  };

  /**
   * The message a reply answers, or null to post it as an ordinary one. A
   * reply answers something in its own conversation: in a channel, what the
   * channel shows; in a thread, its first message or another reply. Deleted
   * since it was chosen, it still goes and says so; removed with older
   * history, it goes as an ordinary message.
   */
  const resolveReplyTarget = (channel: Channel, input: PostInput) => {
    const target = input.replyToId ? store.messages.replyTarget(input.replyToId) : null;
    if (
      target &&
      (target.channelId !== channel.id ||
        (input.threadRootId
          ? input.replyToId !== input.threadRootId && target.threadRootId !== input.threadRootId
          : target.threadRootId !== null && !target.broadcast))
    )
      throw new HttpError(400, "bad_reply_target");
    return target;
  };

  /**
   * The message a forward passes on, or null for none. A forward passes on
   * something its sender can read now, wherever it is. A forward with
   * nothing of its own passes on what it forwards instead, so a message
   * forwarded twice still shows itself rather than an empty card.
   */
  const resolveForward = (userId: ID, forwardFromId: ID | null | undefined): ID | null => {
    if (!forwardFromId) return null;
    const readable = (id: ID) => {
      const found = store.messages.forwardSource(id);
      return found && !found.deleted && store.canAccess(found.channelId, userId) ? found : null;
    };
    const picked = readable(forwardFromId);
    if (!picked)
      throw new HttpError(404, "message_not_found", "That message is no longer there to forward.");
    // One whose original its sender cannot read, or that is gone, has
    // nothing to pass on: its own card is all it shows.
    const source =
      picked.bare && picked.forwardedFromId ? readable(picked.forwardedFromId) : picked;
    if (!source)
      throw new HttpError(
        409,
        "forward_unavailable",
        "What that message forwards is private or deleted, so it cannot be passed on.",
      );
    return source.id;
  };

  /**
   * Posting, in one transaction, in this order: where it goes, what it is,
   * a retry of an earlier request, the workspace's rules, a poll's limits,
   * the thread and the message it answers, joining a public channel, the
   * files and the forward; then the message, its poll, its files, the
   * request it answers and any flag for an admin.
   */
  const post = (input: PostInput): Message => {
    const { poster } = input;
    if (poster.kind === "bot" && !poster.app.scopes.includes("chat:write"))
      throw new ScopeNeeded("missing_scope", "chat:write");
    // Queuing a message spent the budget once, so its delivery is never held
    // back; a note about a call, or a welcome, is the server's, not a request.
    if (
      !input.scheduledId &&
      !input.call &&
      poster.kind !== "workspace" &&
      poster.kind !== "remote"
    )
      spend(poster);
    const userId = userIdOf(poster);

    const message = mutateAudited({ userId, channelId: input.channelId }, (record) => {
      const channel = writableChannel(poster, input.channelId);
      validateInput(userId, input);
      const requestHash = requestHashOf(input);
      const replayed = replayByNonce(userId, input, requestHash);
      if (replayed) return replayed;
      const flagged = checkRules(poster, userId, channel, input);
      requirePollFits(channel, input);
      requireThreadRoot(channel, input.threadRootId);
      const target = resolveReplyTarget(channel, input);
      if (channel.type === "public" && !store.channels.isMember(channel.id, userId)) {
        store.channels.addMember(channel.id, userId);
        record({ type: "member.joined", channelId: channel.id, userId });
      }
      // A file a scheduled message is waiting to send is already promised.
      if (store.files.heldBySchedule(input.fileIds, input.scheduledId ?? null))
        throw new HttpError(
          409,
          "attachments_scheduled",
          "One of these files is part of a scheduled message. Cancel that message to use it here.",
        );
      const forwardedFromId = resolveForward(userId, input.forwardFromId);
      const createdId = store.messages.create({
        channelId: input.channelId,
        userId,
        text: input.text,
        threadRootId: input.threadRootId,
        nonce: input.nonce,
        actions: input.actions,
        broadcast: input.broadcast,
        replyToId: target ? input.replyToId : null,
        replyPing: input.replyPing,
        forwardedFromId,
        call: input.call,
        gif: input.gif ?? null,
      });
      if (input.poll) store.polls.create(createdId, input.poll);
      if (
        !store.files.attach(
          input.fileIds,
          createdId,
          input.channelId,
          userId,
          input.scheduledId ?? null,
        )
      )
        throw new HttpError(400, "invalid_attachments");
      const hydrated = store.messages.get(createdId)!;
      if (input.nonce !== null)
        store.messages.recordRequest(userId, input.nonce, createdId, requestHash);
      if (input.scheduledId) store.scheduled.markSent(input.scheduledId, createdId);
      // Posted, and waiting in Reported messages for an admin (K25).
      if (flagged !== null) store.reports.file(createdId, userId, "rule", flagged);
      record({ type: "message.created", message: hydrated });
      return hydrated;
    });
    queuePreviews(message);
    return message;
  };

  const schedule = (input: ScheduleInput, limits: QueueLimits) => {
    const poster: Poster = { kind: "person", userId: input.userId };
    const requestHash = hashToken(
      JSON.stringify([
        input.channelId,
        input.text,
        input.threadRootId,
        [...input.fileIds].sort(),
        input.sendAt,
        // Absent when false, so a request recorded before this existed still matches.
        ...(input.broadcast ? [true] : []),
        ...(input.repeat ? [{ repeat: input.repeat }] : []),
      ]),
    );
    return mutateAudited({ userId: input.userId, channelId: input.channelId }, () => {
      const channel = writableChannel(poster, input.channelId);
      if (input.nonce) {
        const previous = store.scheduled.request(input.userId, input.nonce);
        if (previous) {
          if (previous.requestHash !== requestHash) throw new HttpError(409, "nonce_conflict");
          const scheduled = store.scheduled.get(previous.scheduledId);
          if (!scheduled)
            throw new HttpError(
              410,
              "scheduled_removed",
              "This message was already scheduled, and has since been removed. OwnBase will not schedule it again.",
            );
          return { scheduled, replayed: true };
        }
      }
      checkPostingRules(store, {
        poster,
        userId: input.userId,
        channel,
        inThread: input.threadRootId !== null,
        threadRootId: input.threadRootId,
        alsoToChannel: input.broadcast,
        text: input.text,
        when: "later",
      });
      // Refused now what would be refused as it goes; a flag waits until it goes.
      checkMessageContent(store, { poster, userId: input.userId, text: input.text });
      if (input.sendAt <= Date.now()) {
        throw new HttpError(400, "send_at_in_past", "Choose a time in the future.");
      }
      // Queuing validates what sending validates, so a message cannot sit in the
      // queue for hours only to be rejected when it comes due.
      requireText(input.text, input.fileIds.length > 0);
      requireThreadRoot(channel, input.threadRootId);
      const repeat = input.repeat ?? null;
      // A file belongs to the one message it is posted in.
      if (repeat && input.fileIds.length > 0)
        throw new HttpError(
          400,
          "repeat_with_files",
          "A repeating message cannot carry files. Remove them, or send it once.",
        );
      // A repeating message starts on the rule's first time from the one chosen:
      // every weekday, chosen for a Saturday, starts on the Monday.
      const sendAt = repeat ? firstRepeat(repeat, input.sendAt) : input.sendAt;
      if (sendAt === null)
        throw new HttpError(
          400,
          "repeat_ends_before_start",
          "The end date is before the first time it would send. Choose a later end date.",
        );
      if (
        new Set(input.fileIds).size !== input.fileIds.length ||
        !store.files.unattached(input.fileIds, channel.id, input.userId)
      ) {
        throw new HttpError(400, "invalid_attachments");
      }
      if (store.files.heldBySchedule(input.fileIds)) {
        throw new HttpError(
          409,
          "attachments_scheduled",
          "One of these files is already part of another scheduled message.",
        );
      }
      if (store.scheduled.outstanding(input.userId) >= limits.perAccount) {
        throw new HttpError(
          409,
          "scheduled_limit",
          `You already have ${limits.perAccount} messages waiting to be sent. Send or cancel some before scheduling more.`,
        );
      }
      if (store.scheduled.outstanding() >= limits.perWorkspace) {
        throw new HttpError(
          409,
          "scheduled_limit",
          "This workspace has as many scheduled messages waiting as it holds. Try again once some have been sent.",
        );
      }
      // Spent here, once: a replay has already returned, and delivery spends nothing.
      spend(poster);
      const scheduled = store.scheduled.schedule({
        channelId: channel.id,
        userId: input.userId,
        text: input.text,
        threadRootId: input.threadRootId,
        fileIds: input.fileIds,
        sendAt,
        broadcast: input.broadcast,
        repeat,
      });
      if (input.nonce)
        store.scheduled.recordRequest(input.userId, input.nonce, scheduled.id, requestHash);
      return { scheduled, replayed: false };
    });
  };

  return { post, schedule };
}

/**
 * A refusal as Slack words it, for everything an app or a webhook posts
 * through: the status an incoming webhook or a response url answers with, and
 * the `error` all of them carry. Where Slack's word differs from ours, theirs
 * is what its SDKs and existing integrations check for.
 *
 * Anything else is thrown on, as is a rate limit: Slack's SDKs read a 429
 * and its retry-after, which the REST answer already carries.
 */
export function slackRefusal(err: unknown): {
  status: number;
  error: string;
  needed?: AppScope;
} {
  if (!(err instanceof HttpError) || err.statusCode === 429) throw err;
  const needed = err instanceof ScopeNeeded ? { needed: err.needed } : {};
  switch (err.code) {
    // Slack's answer for an archived channel would be is_archived; this
    // server has always said channel_not_found, and integrations handle that.
    case "channel_archived":
      return { status: 404, error: "channel_not_found" };
    case "empty_message":
      return { status: 400, error: "no_text" };
    // Slack's word for posting where the channel's posting permissions do not reach.
    case "posting_restricted":
      return { status: 403, error: "restricted_action" };
    default:
      return { status: err.statusCode, error: err.code, ...needed };
  }
}
