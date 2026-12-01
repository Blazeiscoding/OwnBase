import {
  ABOUT_MAX,
  DISPLAY_NAME_MAX,
  MESSAGE_TEXT_MAX,
  PRONOUNS_MAX,
  STATUS_TEXT_MAX,
  TITLE_MAX,
  gifChoice,
  voiceNoteField,
} from "@ownbase/protocol";
import { z } from "zod";

/**
 * What two servers sharing a channel send each other (K32). Everything here
 * comes from another server, so every field is checked and capped, whatever
 * that server's own rules were.
 *
 * Ids are the sender's: `X` is the sender's own id, `~X` one the receiver
 * gave it earlier (see `sharing/ids.ts`).
 */

const wireId = z.string().min(1).max(80);
const secret = z.string().regex(/^[0-9a-f]{64}$/);
const workspaceName = z.string().trim().min(1).max(80);

export const personWire = z.object({
  id: wireId,
  handle: z.string().min(1).max(64),
  displayName: z.string().max(DISPLAY_NAME_MAX),
  isBot: z.boolean(),
  statusText: z.string().max(STATUS_TEXT_MAX),
  statusEmoji: z.string().max(64),
  title: z.string().max(TITLE_MAX).optional(),
  pronouns: z.string().max(PRONOUNS_MAX).optional(),
  about: z.string().max(ABOUT_MAX).optional(),
  timeZone: z.string().max(64).optional(),
  /** Changes when their picture does; absent when they have none. */
  avatarVersion: z.string().max(80).optional(),
  deactivated: z.boolean().optional(),
});
export type PersonWire = z.infer<typeof personWire>;

export const fileWire = z.object({
  id: wireId,
  name: z.string().min(1).max(255),
  mime: z.string().max(255),
  size: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  voice: voiceNoteField.optional(),
});
export type FileWire = z.infer<typeof fileWire>;

export const messageWire = z.object({
  id: wireId,
  userId: wireId,
  text: z.string().max(MESSAGE_TEXT_MAX),
  threadRootId: wireId.nullable(),
  broadcast: z.boolean(),
  replyToId: wireId.nullable().optional(),
  files: z.array(fileWire).max(20).default([]),
  gif: gifChoice.extend({ source: z.string().max(80) }).optional(),
  createdAt: z.number().int().nonnegative(),
});
export type MessageWire = z.infer<typeof messageWire>;

export const wireEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("person"), person: personWire }),
  z.object({ type: z.literal("joined"), userId: wireId }),
  z.object({ type: z.literal("left"), userId: wireId }),
  z.object({ type: z.literal("message"), message: messageWire }),
  z.object({
    type: z.literal("edited"),
    id: wireId,
    text: z.string().max(MESSAGE_TEXT_MAX),
    editedAt: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal("deleted"), id: wireId }),
  z.object({
    type: z.literal("reaction"),
    messageId: wireId,
    userId: wireId,
    emoji: z.string().min(1).max(100),
    on: z.boolean(),
  }),
]);
export type WireEvent = z.infer<typeof wireEvent>;

/** How many changes go in one batch, at most. */
export const BATCH_MAX = 100;

export const eventsBody = z.object({
  /** The number of the first change in `events`; the rest follow on from it. */
  from: z.number().int().positive(),
  events: z.array(wireEvent).min(1).max(BATCH_MAX),
  /** The sender's workspace name now, so a rename reaches the other side. */
  workspaceName: workspaceName.optional(),
});
export type EventsBody = z.infer<typeof eventsBody>;

export const eventsAnswer = z.object({ receivedUpto: z.number().int().nonnegative() });

/** The other server using a share code from this one. */
export const acceptRequest = z.object({
  linkId: wireId,
  token: z.string().min(1).max(200),
  /** Where the other server is reached. */
  peerUrl: z.string().url().max(500),
  /** The link's id on the other server. */
  peerLinkId: wireId,
  secret,
  workspaceId: wireId,
  workspaceName,
});
export type AcceptRequest = z.infer<typeof acceptRequest>;

export const acceptAnswer = z.object({
  workspaceId: wireId,
  workspaceName,
  channel: z.object({
    name: z.string().max(200),
    topic: z.string().max(1000),
    description: z.string().max(4000),
  }),
  people: z.array(personWire).max(5000),
  memberIds: z.array(wireId).max(5000),
});
export type AcceptAnswer = z.infer<typeof acceptAnswer>;

export const verifyRequest = z.object({ challenge: z.string().min(16).max(200) });
export const verifyAnswer = z.object({ proof: z.string().regex(/^[0-9a-f]{64}$/) });

/** What a refusal from the other server says, when it says anything readable. */
export const refusalAnswer = z.object({
  error: z.string().max(80),
  message: z.string().max(500).optional(),
});
