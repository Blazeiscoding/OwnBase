import { existsSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream";
import { promisify } from "node:util";
import { gzip, gzipSync } from "node:zlib";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import multipart from "@fastify/multipart";
import type { LogLevel } from "../config.js";
import { LOGGER_OPTIONS } from "../redact.js";
import { SECURITY_HEADERS } from "../securityHeaders.js";
import { isMissingAsset, webCacheControl } from "../webClient.js";

export interface HttpOptions {
  logger?: boolean | { stream: NodeJS.WritableStream };
  /** The least a line must matter to be written. Default "info". */
  logLevel?: LogLevel;
  maxFileSize: number;
  webDistPath?: string;
  /** Shorter limits, for tests. */
  timeouts?: Partial<HttpTimeouts>;
}

/**
 * An answer shorter than this fits in one packet either way. Longer ones are
 * mostly pages of messages, some 20 kB each, which is more than a new
 * connection sends before it waits for the other side: compressed, the first
 * page arrives a round trip sooner. The web client's own files are compressed
 * when they are built.
 */
const COMPRESS_FROM = 1024;
const gzipped = promisify(gzip);
/**
 * Up to this size an answer is compressed where it is: about 0.1 ms at the
 * fastest level, less than waiting for a free thread in Node's pool, which
 * reading and writing files share. Longer ones still go to the pool.
 */
const COMPRESS_INLINE_UNTIL = 64 * 1024;

/** Whether `accept-encoding` takes gzip, by name or by `*`, and has not refused it with q=0. */
function acceptsGzip(header: string | string[] | undefined): boolean {
  return String(header ?? "")
    .split(",")
    .some((part) => /^\s*(?:gzip|\*)\s*(?:;\s*q=(?!0(?:\.0*)?\s*$).*)?$/i.test(part));
}

export interface HttpTimeouts {
  /**
   * How long a request may take to arrive whole, headers and body. Ends at a
   * WebSocket upgrade, and says nothing about how long the answer takes.
   */
  requestMs: number;
  /** How long a connection may go with nothing sent either way. */
  idleMs: number;
}

/**
 * Fastify turns off Node's own limits unless told otherwise, so without these
 * someone could send a body a byte at a time and hold a connection, its file
 * descriptor and, for an upload, a half-written file and its share of the
 * storage limit for as long as they liked. Sign-in and registration bodies
 * arrive before anyone is known, so that was open to anyone who could reach
 * the port.
 *
 * The request limit sits just above the longest any client waits for an
 * answer (uploadFile's 300 s in the protocol), so nothing a client would still
 * be waiting on is cut. The idle limit is above the longest a handler works
 * without writing (90 s for an AI summary). WebSockets are not touched by
 * either: ws turns the idle limit off on the sockets it takes over.
 */
const HTTP_TIMEOUTS: HttpTimeouts = { requestMs: 330_000, idleMs: 120_000 };

/** Node's own default, kept explicit since the headers come before anything is known. */
const HEADERS_TIMEOUT_MS = 60_000;

/**
 * Asked every few seconds for as long as the server runs, by Docker's health
 * check and by whatever collects the metrics. A line for each would bury the
 * rest of the log, so only those that fail are logged.
 */
const QUIET_ROUTES = new Set(["/api/health", "/metrics"]);

/**
 * One line for each request, written when its answer has gone. Fastify's own
 * writes a line as a request arrives and another as it ends, and only the
 * first says what was asked, so the compose file's 50 MB of log held about an
 * hour of a workspace with 200 people. The line carries the request through
 * the redacting serialiser in redact.ts, so it says what Fastify's did and no
 * more.
 *
 * At "info". Health checks and scrapes that work are at "debug", and those
 * that fail at "warn", since they are asked every few seconds.
 */
class RequestLines extends LogController {
  override incomingRequest(): void {}

  override requestCompleted(
    error: Error | null | undefined,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    const length = Number(reply.getHeader("content-length"));
    const line = {
      req: request,
      res: reply,
      // A tenth of a millisecond is finer than anything a reader acts on.
      responseTime: Math.round(reply.elapsedTime * 10) / 10,
      // Only when the answer says its length: a streamed one may not.
      ...(Number.isFinite(length) ? { bytes: length } : {}),
    };
    if (error) reply.log.error({ ...line, err: error }, "request errored");
    else if (!QUIET_ROUTES.has(request.routeOptions.url ?? ""))
      reply.log.info(line, "request completed");
    else if (reply.statusCode >= 400) reply.log.warn(line, "request completed");
    else reply.log.debug(line, "request completed");
  }
}

export interface Http {
  app: FastifyInstance;
  /**
   * Every route handler still running. Closing the listener destroys the
   * connections but not the handlers behind them: a slash command waiting on
   * its app wakes up afterwards and goes on to read and write the database. So
   * shutdown waits for these to finish before closing it.
   */
  runningHandlers: Set<Promise<void>>;
}

/**
 * Resolves once a handler has handed back its reply and the connection has
 * closed. A handler that returns its reply is through at that point, but when
 * the client left before the whole answer was sent, Fastify leaves the
 * handler's promise unsettled for good (GHSA-xf8g-mcp2-r5vm: settling it let a
 * refused request carry on). The connection closing is not enough by itself,
 * since the handler may still be at work on the database. Call it before the
 * handler runs. A promise asks for `then` as soon as it is given the reply,
 * which is how this knows.
 */
function handedBack(reply: FastifyReply): Promise<void> {
  const then = reply.then;
  return new Promise((resolve) => {
    reply.then = (fulfilled, rejected) => {
      if (!reply.sent) finished(reply.raw, () => resolve());
      then.call(reply, fulfilled, rejected);
    };
  });
}

/** The HTTP server, with everything every route shares and none of the routes. */
export async function createHttp(opts: HttpOptions): Promise<Http> {
  const started = Date.now().toString(36);
  let requests = 0;
  const timeouts = { ...HTTP_TIMEOUTS, ...opts.timeouts };
  const app = Fastify({
    requestTimeout: timeouts.requestMs,
    connectionTimeout: timeouts.idleMs,
    http: {
      headersTimeout: Math.min(HEADERS_TIMEOUT_MS, timeouts.requestMs),
      // Node looks for requests over their limit this often (30 s by default),
      // so one is cut somewhere between the limit and the limit plus this.
      connectionsCheckingInterval: Math.min(30_000, Math.ceil(timeouts.requestMs / 10)),
    },
    // Redacting where the log is configured rather than at each call site: the
    // leak is Fastify's own request logging, which no route goes through.
    logger: opts.logger
      ? {
          ...LOGGER_OPTIONS,
          level: opts.logLevel ?? "info",
          ...(typeof opts.logger === "object" ? opts.logger : {}),
        }
      : false,
    logController: new RequestLines(),
    // Fastify's own ids count up from 1 at every start, so one quoted from an
    // answer could name a request in each run of the server.
    genReqId: () => `${started}-${(requests += 1)}`,
    forceCloseConnections: true,
  });

  const runningHandlers = new Set<Promise<void>>();
  // Before any route, since it only applies to routes added after.
  app.addHook("onRoute", (route) => {
    const handler = route.handler;
    route.handler = function (req, reply) {
      const over = handedBack(reply);
      const result = handler.call(this, req, reply) as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        const settled = Promise.race([Promise.resolve(result), over]).then(
          () => {},
          () => {},
        );
        runningHandlers.add(settled);
        void settled.then(() => runningHandlers.delete(settled));
      }
      return result as ReturnType<typeof handler>;
    };
  });
  // The default allow-list is GET/HEAD/POST only, which silently breaks
  // reactions, edits, deletes, pins and saves in the browser.
  await app.register(cors, {
    origin: true,
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    // How long to wait after "too much at once", for clients on another origin.
    exposedHeaders: ["retry-after"],
  });
  // An upload is one file and at most one field: a voice message's `voice`
  // (under 400 bytes) or a picture's `description` (1,000 characters, under 4 KiB).
  // Fields sent before the file are all held in memory, and the defaults
  // allow 1,000 of 1 MiB each per request, so they are kept to that.
  await app.register(multipart, {
    limits: {
      fileSize: opts.maxFileSize,
      files: 1,
      fields: 1,
      fieldSize: 8 * 1024,
      parts: 2,
    },
  });

  // On every response rather than only on the client's HTML. An API reply is
  // not a page, but it can be navigated to directly, and a header that is
  // always there cannot be forgotten on the one route that needed it.
  app.addHook("onSend", async (_req, reply) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!reply.hasHeader(name)) reply.header(name, value);
    }
  });

  // On Node's thread pool, so it does not hold up the event loop.
  app.addHook("onSend", async (req, reply, payload) => {
    if (typeof payload !== "string" || payload.length < COMPRESS_FROM) return payload;
    if (!String(reply.getHeader("content-type") ?? "").startsWith("application/json"))
      return payload;
    // What must not be stored often holds a secret, which compressing beside
    // words someone else chose could give away by its length (BREACH).
    if (String(reply.getHeader("cache-control") ?? "").includes("no-store")) return payload;
    if (reply.hasHeader("content-encoding")) return payload;
    const vary = reply.getHeader("vary");
    reply.header("vary", vary ? `${String(vary)}, Accept-Encoding` : "Accept-Encoding");
    if (!acceptsGzip(req.headers["accept-encoding"])) return payload;
    const compressed =
      payload.length <= COMPRESS_INLINE_UNTIL
        ? gzipSync(payload, { level: 1 })
        : await gzipped(payload, { level: 1 });
    reply.header("content-encoding", "gzip").removeHeader("content-length");
    return compressed;
  });

  // Slack-style integrations often post `payload=<json>` as a form rather than
  // JSON, so accept that shape too. Small enough not to warrant a plugin.
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => {
      try {
        done(null, Object.fromEntries(new URLSearchParams(body as string)));
      } catch (err) {
        done(err as Error);
      }
    },
  );

  // JSON under a name of its own (RFC 6839), such as SCIM's application/scim+json,
  // which identity providers send to the Enterprise edition's provisioning (P10).
  app.addContentTypeParser(
    /^application\/[a-z0-9.-]+\+json(?:\s*;|$)/i,
    { parseAs: "string" },
    app.getDefaultJsonParser("error", "error"),
  );

  // Serve the browser client (if bundled) so teammates without the app can join.
  const servesWebClient = !!opts.webDistPath && existsSync(join(opts.webDistPath, "index.html"));
  if (servesWebClient) {
    const root = opts.webDistPath!;
    // The build writes a Brotli and a gzip copy of each text file beside it;
    // the plugin sends the one the browser accepts, with Vary: Accept-Encoding.
    await app.register(fastifyStatic, {
      root,
      preCompressed: true,
      setHeaders: (reply, file) => {
        reply.header("cache-control", webCacheControl(root, file));
      },
    });
  }
  app.setNotFoundHandler((req, reply) => {
    const url = req.raw.url ?? "";
    // A Slack Web API method this server does not implement. Slack's answer is
    // `unknown_method`, which its SDK reports by name; a bare 404 would reach
    // a bot as a transport failure that says nothing about why.
    if (/^\/api\/[a-z]+(?:\.[A-Za-z]+)+(?:[?#]|$)/.test(url)) {
      return reply.status(200).send({ ok: false, error: "unknown_method" });
    }
    if (!servesWebClient || url.startsWith("/api/") || url.startsWith("/ws")) {
      return reply.status(404).send({ error: "not_found" });
    }
    if (isMissingAsset(url)) {
      return reply.status(404).header("cache-control", "no-store").send({ error: "not_found" });
    }
    return reply.sendFile("index.html");
  });

  return { app, runningHandlers };
}
