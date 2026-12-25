import type { ID, User } from "@ownbase/protocol";
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from "fastify";
import type { DatabaseSync } from "node:sqlite";
import type { Gateway } from "../gateway.js";
import { HttpError } from "../httpError.js";
import type { LimitKey, Limits, RateLimiter } from "../limits.js";
import type { Route, Router } from "../route.js";
import type { ServerOptions } from "../options.js";
import type { Store } from "../store.js";
import type { BackgroundWork } from "./background.js";
import type { Commits } from "./commit.js";
import type { Confirmations } from "./confirmations.js";
import type { Lifecycle } from "./lifecycle.js";
import type { Network } from "./network.js";
import type { Settings } from "./settings.js";

/**
 * What every feature of the server is built on. `createWorkspaceServer`
 * makes one and hands it to each feature in turn; a feature's handlers are
 * plain functions over it, so they can be called without going through HTTP.
 */
export interface ServerContext {
  opts: ServerOptions;
  app: FastifyInstance;
  log: FastifyBaseLogger;
  db: DatabaseSync;
  store: Store;
  settings: Settings;
  gateway: Gateway;
  /** Registers one declared endpoint; see route.ts. */
  route: Route;
  /** The signed-in caller, checked again, for a handler that yields before it writes. */
  requireUser(req: FastifyRequest): User;
  ticketFor: Router["ticketFor"];
  mediaTicketFor: Router["mediaTicketFor"];
  /** Which sessions' people have lately shown who they are. */
  confirmations: Confirmations;
  /** Spends one unit of a limit, or throws the 429 that says when to come back. */
  ration(name: keyof Limits, key: string): void;
  /** Spends one unit of each limit, or of none and throws as `ration` does. */
  rationAll(spends: readonly LimitKey[]): void;
  /** Null when rationing is off. */
  limiter: RateLimiter | null;
  recordEvent: Commits["recordEvent"];
  mutate: Commits["mutate"];
  onRecorded: Commits["onRecorded"];
  onPublished: Commits["onPublished"];
  background: BackgroundWork;
  network: Network;
  lifecycle: Lifecycle;
}

/** Spends one unit of each limit named, refusing with when to come back once any is spent. */
export function rationWith(limiter: RateLimiter | null) {
  return (spends: readonly LimitKey[]): void => {
    if (!limiter) return;
    const { ok, retryAfterMs } = limiter.takeAll(spends);
    if (ok) return;
    const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
    throw new HttpError(
      429,
      "too_many_requests",
      "That is more than this workspace allows for now. Try again shortly.",
      seconds,
    );
  };
}

/** The conversation, if the caller may read it; 404s otherwise, so its existence stays hidden. */
export function requireChannelAccess(store: Store, channelId: ID, user: User) {
  const channel = store.channels.get(channelId);
  if (!channel || !store.canAccess(channelId, user.id)) {
    throw new HttpError(404, "channel_not_found");
  }
  return channel;
}

/** A message the caller may read, or a 404 that does not say whether it exists. */
export function requireVisibleMessage(store: Store, messageId: ID, user: User) {
  const message = store.messages.get(messageId);
  if (!message || !store.canAccess(message.channelId, user.id)) {
    throw new HttpError(404, "message_not_found");
  }
  return message;
}

/**
 * Someone from another workspace (K32) is only ever in the channels shared
 * with it, and their own workspace manages their account.
 */
export const remoteRefused = () =>
  new HttpError(
    403,
    "remote_person",
    "People from another workspace are only in the channels shared with it.",
  );

/** Guests read and take part in public channels; private rooms and DMs are closed to them. */
export const guestRestricted = () =>
  new HttpError(403, "guest_restricted", "Guests can only be in public channels.");

/** The type a picture's request declares; none when its body was not raw bytes. */
export const declaredPictureType = (req: FastifyRequest): string | undefined =>
  Buffer.isBuffer(req.body) ? req.headers["content-type"] : undefined;
