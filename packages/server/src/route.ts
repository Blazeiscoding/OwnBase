import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from "fastify";
import { ZodError, ZodType } from "zod";
import {
  fillPath,
  requestSchemas,
  roleMayCall,
  type App,
  type BodyOf,
  type DownloadTicket,
  type Endpoint,
  type EndpointSpec,
  type JsonAnswer,
  type PathParams,
  type QueryOf,
  type SchemaRef,
  type User,
} from "@ownbase/protocol";
import { hashToken } from "./auth.js";
import { DownloadTickets, MediaTickets } from "./core/downloadTickets.js";
import { bearerToken } from "./core/network.js";
import { HttpError, passwordChangeRequired } from "./httpError.js";

declare module "fastify" {
  interface FastifyContextConfig {
    endpoint?: EndpointSpec;
  }
}

type CallerOf<E extends EndpointSpec> = E["access"] extends "public" | "bot" | "app"
  ? undefined
  : User;

/**
 * The reply of a route that answers with JSON: its headers and status, but
 * not its answer, which is what the handler returns. A sent reply is
 * thenable, so returning one would satisfy any declared answer.
 */
interface JsonReply {
  header(name: string, value: string): JsonReply;
  status(statusCode: number): JsonReply;
  hasHeader(name: string): boolean;
}

/** Slack's arguments, read by the route itself, may also be refused by it, with a status of its own. */
type SendsItself<E> = E extends { answer: JsonAnswer<unknown> }
  ? E extends { body: "slack" }
    ? true
    : false
  : true;

export interface RouteContext<E extends EndpointSpec> {
  req: FastifyRequest;
  reply: SendsItself<E> extends true ? FastifyReply : JsonReply;
  /** Who is signed in, by their header or by the download ticket that stands in for it. */
  user: CallerOf<E>;
  /** The app calling, for a Slack Web API method, by its bot token or its app-level token. */
  bot: E["access"] extends "bot" | "app" ? App : undefined;
  params: PathParams<E["path"]>;
  query: QueryOf<E>;
  body: E extends { body: "image" | "signed" }
    ? Buffer
    : E extends { body: "slack" }
      ? unknown
      : BodyOf<E>;
  /**
   * Refuses the change unless the caller showed lately that it is them, as
   * `confirm` on the endpoint does, for a handler that asks only in some cases:
   * by what is asked for, or by who asks.
   */
  requireConfirmed: () => void;
}

/** What a handler returns: the declared JSON, or the reply it sent. */
type HandlerResult<E extends EndpointSpec> =
  E["answer"] extends JsonAnswer<infer T>
    ? SendsItself<E> extends true
      ? T | FastifyReply
      : T
    : FastifyReply;

export type RouteHandler<E extends EndpointSpec> = (
  context: RouteContext<E>,
) => Promise<HandlerResult<E>>;

/**
 * Registers one declared endpoint. The handler is a type of its own, held to
 * `RouteHandler<E>`, so that the literal answers it returns stay literal.
 */
export type Route = <E extends Endpoint, H extends RouteHandler<E>>(
  endpoint: E,
  handler: H,
) => void;

export interface RouterOptions {
  app: FastifyInstance;
  sessionUser(tokenHash: string): User | null;
  mustChangePassword(userId: string): boolean;
  /** Whether this session's person signed in, or gave their password, lately; see `Confirmations`. */
  confirmedLately(tokenHash: string): boolean;
  appForToken(tokenHash: string): App | null;
  appForAppLevelToken(tokenHash: string): App | null;
}

export interface Router {
  route: Route;
  /**
   * The signed-in caller of the request's route, by the route's own access:
   * for a handler that yields and must check again that the session is
   * still good before it goes on.
   */
  signedIn(req: FastifyRequest): User;
  /**
   * A ticket that opens `endpoint`'s download at `params` once, for the
   * session `req` was signed in with.
   */
  ticketFor<E extends Endpoint & { ticket: true }>(
    req: FastifyRequest,
    user: User,
    endpoint: E,
    params: PathParams<E["path"]>,
  ): DownloadTicket;
  /**
   * A media ticket that plays `endpoint`'s file at `params` in place, for the
   * session `req` was signed in with; see `MediaTickets`.
   */
  mediaTicketFor<E extends Endpoint & { mediaTicket: true }>(
    req: FastifyRequest,
    user: User,
    endpoint: E,
    params: PathParams<E["path"]>,
  ): DownloadTicket;
}

function schemaFor(ref: SchemaRef | undefined): ZodType | undefined {
  if (ref === undefined || typeof ref !== "string") return ref;
  const found = (requestSchemas as Record<string, unknown>)[ref];
  if (!(found instanceof ZodType)) throw new Error(`${ref} is not a request schema`);
  return found;
}

/**
 * The app a Web API call is made as. Slack takes the token as a bearer header
 * or as a `token` field in the body, and code written against it uses both.
 */
function slackToken(req: FastifyRequest): string | null {
  const body = req.body as { token?: unknown } | undefined;
  return bearerToken(req) ?? (typeof body?.token === "string" ? body.token : null);
}

/**
 * Registers every REST route from its declaration: signs the caller in,
 * checks their access, validates the params, query and body, and answers
 * every refusal in one shape, `{ error, message }` with its status.
 */
/**
 * Whether `err` says the disk (or the database's own size cap) is full:
 * node:sqlite's SQLITE_FULL, primary code 13 under any extended one, or a
 * file write's ENOSPC.
 */
function isDiskFull(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { code, errcode } = err as { code?: unknown; errcode?: unknown };
  if (code === "ENOSPC") return true;
  return code === "ERR_SQLITE_ERROR" && typeof errcode === "number" && (errcode & 0xff) === 13;
}

/**
 * The session a ticket in the query stands in for: undefined when the route
 * takes none or none was given, null when the one given opens nothing. A
 * download ticket (`?download=`) is spent by a GET, never a HEAD, so a link
 * checker cannot use one up; a media ticket (`?media=`) is used by every GET
 * or HEAD a video makes, and never beside a download ticket.
 */
function ticketSession(
  req: FastifyRequest,
  endpoint: EndpointSpec,
  tickets: DownloadTickets,
  mediaTickets: MediaTickets,
): string | null | undefined {
  const { download, media } = req.query as { download?: unknown; media?: unknown };
  const path = () => fillPath(endpoint.path, req.params as Record<string, string>);
  if (endpoint.mediaTicket && media !== undefined) {
    const usable = req.method === "GET" || req.method === "HEAD";
    return usable && typeof media === "string" && download === undefined
      ? mediaTickets.use(media, path())
      : null;
  }
  if (!endpoint.ticket || download === undefined) return undefined;
  return req.method === "GET" && typeof download === "string"
    ? tickets.spend(download, path())
    : null;
}

export function createRouter(opts: RouterOptions): Router {
  const { app } = opts;
  const tickets = new DownloadTickets();
  const mediaTickets = new MediaTickets();
  /** The session a spent ticket stood in for, for the request that spent it. */
  const ticketSessions = new WeakMap<FastifyRequest, string>();

  const sessionHashOf = (req: FastifyRequest): string | null => {
    const spent = ticketSessions.get(req);
    if (spent) return spent;
    const token = bearerToken(req);
    return token ? hashToken(token) : null;
  };
  const issuingSession = (req: FastifyRequest): string => {
    const sessionHash = sessionHashOf(req);
    if (!sessionHash) throw new HttpError(401, "unauthorized");
    return sessionHash;
  };

  // A route registered any other way would skip signing in and validation.
  app.addHook("onRoute", (added) => {
    if (/^\/(api|hooks)\//.test(added.url) && !added.config?.endpoint) {
      throw new Error(`${String(added.method)} ${added.url} is not a declared endpoint`);
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: "invalid_request", details: err.issues });
    }
    if (err instanceof HttpError) {
      if (err.retryAfter !== undefined) reply.header("retry-after", String(err.retryAfter));
      return reply.status(err.statusCode).send({ error: err.code, message: err.message });
    }
    const fastifyErr = err as { statusCode?: number; message?: string; code?: unknown };
    if (
      fastifyErr.code === "FST_PARTS_LIMIT" ||
      fastifyErr.code === "FST_FIELDS_LIMIT" ||
      fastifyErr.code === "FST_FILES_LIMIT"
    ) {
      return reply.status(413).send({
        error: "too_many_parts",
        message: "Send one file per upload, with nothing extra.",
      });
    }
    // On the request's own logger, so the line carries the request's id, and
    // the route by its pattern, since an address can hold a secret.
    const failed = { err, method: req.method, route: req.routeOptions.url };
    if (isDiskFull(err)) {
      req.log.error(failed, "the disk is full");
      return reply.status(507).send({
        error: "disk_full",
        message:
          "The server's disk is full, so nothing new can be saved. Ask whoever hosts it to free space.",
      });
    }
    if (typeof fastifyErr.statusCode === "number" && fastifyErr.statusCode < 500) {
      return reply
        .status(fastifyErr.statusCode)
        .send({ error: "bad_request", message: fastifyErr.message });
    }
    req.log.error(failed, "request failed");
    return reply.status(500).send({ error: "internal", requestId: req.id });
  });

  const signIn = (req: FastifyRequest, endpoint: EndpointSpec): User => {
    const sessionHash = sessionHashOf(req);
    const user = sessionHash ? opts.sessionUser(sessionHash) : null;
    if (!user) throw new HttpError(401, "unauthorized");
    const allowed = roleMayCall(endpoint.access, user.role);
    if (!allowed && user.role === "guest") {
      throw new HttpError(
        403,
        "guest_not_allowed",
        "Guests cannot do this. Create an account to do it.",
      );
    }
    if (!endpoint.whileLocked && opts.mustChangePassword(user.id)) throw passwordChangeRequired();
    if (!allowed && endpoint.access === "owner") {
      throw new HttpError(403, "owner_only", "Only the workspace's owner can do this.");
    }
    if (!allowed && endpoint.access === "admin")
      throw new HttpError(403, "admin_only", "Only the workspace's owner and admins can do this.");
    return user;
  };

  /**
   * Signs in as the session a ticket stood in for (`ticketSession`), as its
   * header would. Any refusal is a 404, which says nothing of what the ticket
   * was for.
   */
  const signInByTicket = (
    req: FastifyRequest,
    reply: FastifyReply,
    endpoint: EndpointSpec,
    sessionHash: string | null,
  ): User => {
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    if (!sessionHash) throw new HttpError(404, "not_found");
    ticketSessions.set(req, sessionHash);
    try {
      return signIn(req, endpoint);
    } catch {
      throw new HttpError(404, "not_found");
    }
  };

  /**
   * Refuses a change that asks for proof (`confirm`) from a session without a
   * recent one. The words are for an app too old to ask for the password
   * itself: signing in again is the way through in every app, and the only
   * one for an admin whose workspace takes no passwords but the owner's.
   */
  const requireConfirmed = (req: FastifyRequest, { confirm }: EndpointSpec): void => {
    if (!confirm) return;
    if (confirm !== true) {
      const sent = (req.body ?? {}) as Record<string, unknown>;
      if (!confirm.some((field) => sent[field] !== undefined)) return;
    }
    requireProof(req);
  };

  /** Refuses the caller unless its session has a recent proof; see `requireConfirmed`. */
  const requireProof = (req: FastifyRequest): void => {
    const sessionHash = sessionHashOf(req);
    if (sessionHash && opts.confirmedLately(sessionHash)) return;
    throw new HttpError(
      403,
      "confirm_required",
      "This change needs a recent sign-in. Sign out, sign in again, then make it within 10 minutes.",
    );
  };

  const route: Route = (endpoint, handler) => {
    const query = schemaFor(endpoint.query);
    const body =
      endpoint.body === "image" ||
      endpoint.body === "file" ||
      endpoint.body === "slack" ||
      endpoint.body === "signed"
        ? undefined
        : schemaFor(endpoint.body);
    const options: RouteOptions = {
      method: endpoint.method,
      url: endpoint.path,
      config: { endpoint },
      handler: async (req: FastifyRequest, reply: FastifyReply) => {
        let user: User | null | undefined;
        let bot: App | undefined;
        if (endpoint.access === "app") {
          const token = slackToken(req);
          const hash = token ? hashToken(token) : null;
          const caller = hash ? opts.appForAppLevelToken(hash) : null;
          if (!caller) {
            // Slack's own words for a bot token used where an app-level one
            // belongs, which Bolt prints as it is.
            return hash && opts.appForToken(hash)
              ? { ok: false, error: "not_allowed_token_type" }
              : { ok: false, error: "invalid_auth" };
          }
          bot = caller;
        } else if (endpoint.access === "bot") {
          const token = slackToken(req);
          const caller = token ? opts.appForToken(hashToken(token)) : null;
          if (!caller) return { ok: false, error: "invalid_auth" };
          // Which scopes the token holds, on every answer to it, as Slack says.
          reply.header("x-oauth-scopes", caller.scopes.join(","));
          bot = caller;
        } else if (endpoint.access !== "public") {
          const ticketed = ticketSession(req, endpoint, tickets, mediaTickets);
          user =
            ticketed !== undefined
              ? signInByTicket(req, reply, endpoint, ticketed)
              : signIn(req, endpoint);
          // A ticket was given to a session that had shown it.
          if (ticketed === undefined) requireConfirmed(req, endpoint);
        }
        const context = {
          req,
          reply,
          user,
          bot,
          params: req.params,
          query: query?.parse(req.query),
          body: body
            ? body.parse(req.body ?? (endpoint.bodyOptional ? {} : undefined))
            : endpoint.body === "image" || endpoint.body === "signed"
              ? Buffer.isBuffer(req.body)
                ? req.body
                : Buffer.alloc(0)
              : req.body,
          requireConfirmed: () => requireProof(req),
        } as RouteContext<typeof endpoint>;
        if (endpoint.status) reply.status(endpoint.status);
        return handler(context) as Promise<unknown>;
      },
    };
    if (endpoint.body !== "image" && endpoint.body !== "signed") {
      app.route(options);
      return;
    }
    // A picture arrives as itself, typed by its Content-Type, so these routes
    // read every body as bytes, whatever it says it is, and the picture's own
    // check answers. Another server's signed request is read the same way,
    // since its signature covers the bytes as they were sent.
    void app.register(async (scope) => {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) =>
        done(null, body),
      );
      scope.route(options);
    });
  };

  return {
    route,
    signedIn(req) {
      const endpoint = req.routeOptions.config.endpoint;
      if (!endpoint) throw new Error(`${req.method} ${req.url} is not a declared route`);
      return signIn(req, endpoint);
    },
    ticketFor: (req, user, endpoint, params) =>
      tickets.issue(fillPath(endpoint.path, params), user.id, issuingSession(req)),
    mediaTicketFor: (req, user, endpoint, params) =>
      mediaTickets.issue(fillPath(endpoint.path, params), user.id, issuingSession(req)),
  };
}
