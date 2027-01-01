import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Outbound HTTP for integrations.
 *
 * Slash commands and event subscriptions make the *server* call an address an
 * admin typed. On a self-hosted box that server usually sits inside the same
 * LAN as a router admin page, a NAS, a hypervisor, or a cloud metadata
 * endpoint — so an unguarded fetch here turns "workspace admin" into "can
 * probe the host's private network" (SSRF). Every address is therefore checked
 * against the private ranges before we connect, and the check runs inside the
 * socket's own DNS lookup so a name that resolves to a public address once and
 * a private one a moment later (DNS rebinding) still cannot get through.
 *
 * LAN-hosted bots are a legitimate thing to want in a LAN-first product, so
 * the block is a default, not a law: `--allow-private-hooks` turns it off.
 */

class OutboundError extends Error {
  constructor(
    public code: "blocked_host" | "unreachable" | "timeout" | "too_large" | "aborted",
    message: string,
    /** The same call would end the same way, though `code` alone does not say so. */
    readonly lasting = false,
  ) {
    super(message);
  }
}

export { OutboundError };

function ipv4IsPrivate(b: number[]): boolean {
  const [a, second] = b as [number, number, number, number];
  if (a === 0) return true; // "this network"
  if (a === 10) return true;
  if (a === 127) return true; // loopback
  if (a === 169 && second === 254) return true; // link-local, incl. cloud metadata
  if (a === 172 && second >= 16 && second <= 31) return true;
  if (a === 192 && second === 168) return true;
  if (a === 100 && second >= 64 && second <= 127) return true; // carrier NAT
  if (a === 192 && second === 0) return true; // IETF protocol assignments
  if (a === 198 && (second === 18 || second === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((p) => Number(p));
  if (bytes.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return bytes;
}

/**
 * An IPv6 address as its eight 16-bit groups, with a dotted IPv4 tail read as
 * the last two; null for anything else.
 */
function parseIpv6(ip: string): number[] | null {
  let text = ip;
  const tail: number[] = [];
  const dotted = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const v4 = parseIpv4(dotted[1]!);
    if (!v4) return null;
    tail.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
    text = text.slice(0, text.length - dotted[1]!.length);
    // "::ffff:" keeps its "::"; "1:2:3:4:5:6:" loses the colon before the tail.
    if (text.endsWith(":") && !text.endsWith("::")) text = text.slice(0, -1);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const read = (half: string | undefined) => (half ? half.split(":") : []);
  const head = read(halves[0]);
  const rest = read(halves[1]);
  const groups: number[] = [];
  for (const part of [...head, ...rest]) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  const missing = 8 - groups.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return [
    ...groups.slice(0, head.length),
    ...Array<number>(missing).fill(0),
    ...groups.slice(head.length),
    ...tail,
  ];
}

/** The IPv4 address in two 16-bit groups. */
const ipv4Of = (high: number, low: number) => [high >> 8, high & 0xff, low >> 8, low & 0xff];

/** True for anything we refuse to let an admin-supplied URL reach. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = parseIpv4(ip);
  if (v4) return ipv4IsPrivate(v4);

  const addr = ip.toLowerCase().split("%")[0]!; // drop any zone index
  const g = parseIpv6(addr);
  if (!g) return true; // unexpected shape; refuse rather than guess
  const [first, second] = g as [number, number];
  // IPv4-mapped and IPv4-compatible forms hide a v4 address inside a v6 one,
  // and so do the unspecified address and loopback (::, ::1).
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0 || g[5] === 0xffff))
    return g[5] === 0 && g[6] === 0 ? true : ipv4IsPrivate(ipv4Of(g[6]!, g[7]!));
  // NAT64 (64:ff9b::/96) reaches the IPv4 address in its last 32 bits; the
  // local-use prefix (64:ff9b:1::/48) is never public.
  if (first === 0x64 && second === 0xff9b) {
    if (g.slice(2, 6).every((n) => n === 0)) return ipv4IsPrivate(ipv4Of(g[6]!, g[7]!));
    if (g[2] === 1) return true;
  }
  // 6to4 (2002::/16) reaches the IPv4 address in its next 32 bits.
  if (first === 0x2002) return ipv4IsPrivate(ipv4Of(g[1]!, g[2]!));
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local, deprecated
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

/** How long a call out waits for its answer, unless it says otherwise. */
export const OUTBOUND_TIMEOUT_MS = 4000;
/** The most of an answer a call out reads, unless it says otherwise. */
export const OUTBOUND_MAX_BYTES = 64 * 1024;

export interface OutboundOptions {
  /** Skips the private-range check. Set by --allow-private-hooks. */
  allowPrivate?: boolean;
  timeoutMs?: number;
  /** Response bytes read before we give up; replies are meant to be small. */
  maxBytes?: number;
  headers?: Record<string, string>;
  /**
   * Ends the call early. The server aborts every outbound call when it shuts
   * down, so an app that is slow to answer cannot hold the process open for
   * the whole of its timeout.
   */
  signal?: AbortSignal;
  /**
   * Which addresses are refused, in place of the private ranges. Tests use it
   * to let a loopback test server through while every other private address
   * is still refused.
   */
  blocked?: (address: string) => boolean;
}

export interface OutboundResponse {
  status: number;
  body: string;
  contentType: string;
}

/** What one exchange gave back, before anyone decides what its bytes mean. */
interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  /** The body went past `maxBytes` and was cut there (`truncate`). */
  truncated: boolean;
}

function isBlocked(address: string, opts: OutboundOptions): boolean {
  if (opts.blocked) return opts.blocked(address);
  return !opts.allowPrivate && isPrivateAddress(address);
}

function refusal(parsed: URL, opts: OutboundOptions): OutboundError | null {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return new OutboundError("blocked_host", "only http(s) URLs are allowed");
  }
  // A URL that already names an address never goes through DNS, so `lookup`
  // below would not see it. Check the literal here or "http://127.0.0.1" walks
  // straight past the guard.
  const literal = parsed.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) !== 0 && isBlocked(literal, opts)) {
    return new OutboundError(
      "blocked_host",
      `${literal} is a private address; start the server with --allow-private-hooks to allow this`,
    );
  }
  return null;
}

interface ExchangeOptions extends OutboundOptions {
  /** Cut a body at `maxBytes` rather than refuse it. */
  truncate?: boolean;
  /**
   * Where a body with this status goes as it comes, in place of being kept:
   * still at most `maxBytes`, and the call ends once it is all written.
   * Null keeps the body, as for a refusal to read.
   */
  into?: (status: number) => Writable | null;
  /** The most of a body kept rather than given to `into`; `maxBytes` when unset. */
  keptBytes?: number;
}

/**
 * One request to one address, guarded: the address is checked inside the
 * socket's own DNS lookup, and the whole call, not just a quiet socket, has a
 * deadline. A body past `maxBytes` is refused, or cut there with `truncate`.
 */
function exchange(
  parsed: URL,
  method: "GET" | "POST",
  payload: Buffer | null,
  headers: Record<string, string>,
  opts: ExchangeOptions,
): Promise<RawResponse> {
  const timeoutMs = opts.timeoutMs ?? OUTBOUND_TIMEOUT_MS;
  const sinkBytes = opts.maxBytes ?? OUTBOUND_MAX_BYTES;
  const maxBytes = opts.keptBytes ?? sinkBytes;
  const refused = refusal(parsed, opts);
  if (refused) return Promise.reject(refused);
  if (opts.signal?.aborted) {
    return Promise.reject(new OutboundError("aborted", "the server is shutting down"));
  }

  return new Promise<RawResponse>((resolve, reject) => {
    const request = parsed.protocol === "https:" ? httpsRequest : httpRequest;
    let settled = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let release = () => {};
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      release();
      fn();
    };

    const req = request(
      parsed,
      {
        method,
        headers: {
          ...(payload ? { "content-length": String(payload.byteLength) } : {}),
          "user-agent": "OwnBase",
          ...headers,
          ...opts.headers,
        },
        // Runs for the address the socket is about to use, so there is no gap
        // between "we checked it" and "we connected to it".
        lookup: (hostname, options, callback) => {
          const cb = callback as any;
          dnsLookup(hostname, options, (err, address, family) => {
            if (err) return cb(err);
            const addresses = Array.isArray(address) ? address : [{ address, family }];
            for (const a of addresses) {
              if (isBlocked(a.address, opts)) {
                return cb(
                  new OutboundError(
                    "blocked_host",
                    `${hostname} resolves to the private address ${a.address}; ` +
                      "start the server with --allow-private-hooks to allow this",
                  ),
                );
              }
            }
            return Array.isArray(address) ? cb(null, addresses) : cb(null, address, family);
          });
        },
      },
      (res) => {
        const sink = opts.into?.(res.statusCode ?? 0);
        if (sink) {
          // A failure on either side, a deadline or a shutdown tears both down,
          // so whoever reads `sink` hears that the copy stopped.
          pipeBody(res, sink, sinkBytes).then(
            () =>
              finish(() => resolve({ ...answer(res), body: Buffer.alloc(0), truncated: false })),
            (err: unknown) =>
              finish(() => {
                req.destroy();
                reject(
                  err instanceof OutboundError
                    ? err
                    : new OutboundError("unreachable", "the copy stopped part way"),
                );
              }),
          );
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const done = (truncated: boolean) =>
          finish(() => resolve({ ...answer(res), body: Buffer.concat(chunks), truncated }));
        res.on("data", (chunk: Buffer) => {
          if (settled) return;
          if (size + chunk.byteLength > maxBytes) {
            if (opts.truncate) {
              chunks.push(chunk.subarray(0, maxBytes - size));
              size = maxBytes;
              done(true);
              res.destroy();
              return;
            }
            finish(() => {
              res.destroy();
              reject(new OutboundError("too_large", "response body too large"));
            });
            return;
          }
          size += chunk.byteLength;
          chunks.push(chunk);
        });
        res.on("end", () => done(false));
        res.on("error", () =>
          finish(() =>
            reject(
              new OutboundError(
                "unreachable",
                "the connection closed before the whole answer came",
              ),
            ),
          ),
        );
      },
    );

    const onAbort = () => {
      finish(() => {
        req.destroy();
        reject(new OutboundError("aborted", "the server is shutting down"));
      });
    };
    // A long-lived shutdown signal must not retain a listener for each call.
    release = () => opts.signal?.removeEventListener("abort", onAbort);

    req.setTimeout(timeoutMs, () => {
      finish(() => {
        req.destroy();
        reject(new OutboundError("timeout", "the endpoint did not answer in time"));
      });
    });
    req.on("error", (err) =>
      finish(() =>
        reject(
          err instanceof OutboundError
            ? err
            : new OutboundError("unreachable", (err as Error).message),
        ),
      ),
    );

    // Socket timeout only detects inactivity. A streaming endpoint can keep
    // sending bytes forever, so cap the entire DNS/connect/write/read call.
    deadline = setTimeout(() => {
      finish(() => {
        req.destroy();
        reject(new OutboundError("timeout", "the endpoint did not answer in time"));
      });
    }, timeoutMs);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    if (payload) req.end(payload);
    else req.end();
  });
}

/** An answer's status and headers. */
const answer = (res: IncomingMessage) => ({ status: res.statusCode ?? 0, headers: res.headers });

/** Writes `res`'s body into `sink` as it comes, refusing it past `limit` bytes. */
function pipeBody(res: IncomingMessage, sink: Writable, limit: number): Promise<void> {
  let written = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      written += chunk.byteLength;
      if (written > limit) done(new OutboundError("too_large", "response body too large"));
      else done(null, chunk);
    },
  });
  return pipeline(res, meter, sink);
}

function parseUrl(url: string): URL | OutboundError {
  try {
    return new URL(url);
  } catch {
    return new OutboundError("blocked_host", "not a valid URL");
  }
}

/**
 * POSTs a body and returns the (small) response. Redirects are not followed:
 * a redirect is exactly how a vetted public host would hand us a private one.
 */
export async function postToUrl(
  url: string,
  body: string | Buffer,
  contentType: string,
  opts: OutboundOptions = {},
): Promise<OutboundResponse> {
  const parsed = parseUrl(url);
  if (parsed instanceof OutboundError) throw parsed;
  const res = await exchange(
    parsed,
    "POST",
    typeof body === "string" ? Buffer.from(body, "utf8") : body,
    {
      "content-type": contentType,
      accept: "application/json, text/plain;q=0.9, */*;q=0.8",
    },
    opts,
  );
  return {
    status: res.status,
    body: res.body.toString("utf8"),
    contentType: String(res.headers["content-type"] ?? ""),
  };
}

/**
 * POSTs bytes, such as an encrypted push message, and gives back the status
 * and headers; the body of the answer is not wanted. Guarded as `postToUrl`.
 */
export async function postBytes(
  url: string,
  body: Buffer,
  headers: Record<string, string>,
  opts: OutboundOptions = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  const parsed = parseUrl(url);
  if (parsed instanceof OutboundError) throw parsed;
  const res = await exchange(parsed, "POST", body, headers, { ...opts, truncate: true });
  return { status: res.status, headers: res.headers };
}

export interface FetchedPage {
  status: number;
  /** Where the answer came from, after any redirects. */
  url: string;
  contentType: string;
  body: Buffer;
  /** Cut at `maxBytes`, with `truncate`. */
  truncated: boolean;
  /** The Retry-After header, as it was sent. */
  retryAfter: string | null;
}

/**
 * GETs an address someone else wrote, as a link preview does. Each redirect
 * is a new address and goes through the same check as the first, so a public
 * page cannot hand the server a private one; at most `maxRedirects` are
 * followed. `timeoutMs` covers every hop together, and with `truncate` a long
 * answer is cut at `maxBytes` rather than refused. With `allowHost`, every
 * hop must also be to a host it allows, such as a GIF provider's own servers.
 */
export async function getFromUrl(
  url: string,
  opts: OutboundOptions & {
    accept: string;
    maxRedirects?: number;
    truncate?: boolean;
    allowHost?: (hostname: string) => boolean;
  },
): Promise<FetchedPage> {
  const until = Date.now() + (opts.timeoutMs ?? OUTBOUND_TIMEOUT_MS);
  let current = parseUrl(url);
  for (let hop = 0; ; hop++) {
    if (current instanceof OutboundError) throw current;
    if (opts.allowHost && !opts.allowHost(current.hostname.toLowerCase()))
      throw new OutboundError("blocked_host", `${current.hostname} is not an allowed host`);
    const left = until - Date.now();
    if (left <= 0) throw new OutboundError("timeout", "the endpoint did not answer in time");
    const res = await exchange(
      current,
      "GET",
      null,
      { accept: opts.accept },
      { ...opts, timeoutMs: left },
    );
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && typeof location === "string") {
      if (hop >= (opts.maxRedirects ?? 3))
        throw new OutboundError("unreachable", "too many redirects", true);
      current = parseUrl(new URL(location, current).toString());
      continue;
    }
    return {
      status: res.status,
      url: current.toString(),
      contentType: String(res.headers["content-type"] ?? ""),
      body: res.body,
      truncated: res.truncated,
      retryAfter: res.headers["retry-after"]?.toString() ?? null,
    };
  }
}

/**
 * GETs an address with no redirects followed, as `getFromUrl` does, but a
 * body with a status `into` takes is written there as it comes rather than
 * held: a file of any size costs the same little memory. Done once it is all
 * written; a body past `maxBytes` is refused part way and `into`'s stream is
 * destroyed, as it is when the call fails or the deadline passes. Any other
 * body is kept, up to `keptBytes`, and given back as `getFromUrl` gives it.
 */
export async function streamFromUrl(
  url: string,
  into: (status: number) => Writable | null,
  opts: OutboundOptions & { accept: string; keptBytes?: number },
): Promise<Omit<FetchedPage, "url" | "truncated">> {
  const parsed = parseUrl(url);
  if (parsed instanceof OutboundError) throw parsed;
  const res = await exchange(parsed, "GET", null, { accept: opts.accept }, { ...opts, into });
  return {
    status: res.status,
    contentType: String(res.headers["content-type"] ?? ""),
    body: res.body,
    retryAfter: res.headers["retry-after"]?.toString() ?? null,
  };
}

/**
 * A `fetch` that goes through this guard, for code written against `fetch`
 * that calls an address someone set up, such as a single sign-on provider's.
 * Private addresses are refused as `allowPrivate` and `blocked` say,
 * redirects come back as they are rather than being followed, and an answer
 * past `maxBytes` is refused. It does GET and POST with a text or form body,
 * which is all such callers send. A refusal rejects as `fetch` does, with a
 * `TypeError` whose cause says why.
 */
export function guardedFetch(opts: OutboundOptions): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (method !== "GET" && method !== "POST")
      throw new TypeError("fetch failed", { cause: new Error(`${method} is not sent here`) });
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => (headers[name] = value));
    const body = init?.body;
    if (body instanceof URLSearchParams && !headers["content-type"])
      headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    if (body != null && typeof body !== "string" && !(body instanceof URLSearchParams))
      throw new TypeError("fetch failed", {
        cause: new Error("only a text or form body is sent here"),
      });
    const signals = [opts.signal, init?.signal ?? undefined].filter((s): s is AbortSignal => !!s);
    let res: RawResponse;
    try {
      const parsed = parseUrl(url);
      if (parsed instanceof OutboundError) throw parsed;
      res = await exchange(
        parsed,
        method,
        body == null ? null : Buffer.from(String(body), "utf8"),
        headers,
        { ...opts, signal: signals.length ? AbortSignal.any(signals) : undefined },
      );
    } catch (err) {
      // The guard's own words name a flag of the server's; whoever reads this
      // set the address, not the server.
      const cause =
        err instanceof OutboundError && err.code === "blocked_host"
          ? new Error("this server does not call private addresses")
          : err;
      // oxlint-disable-next-line preserve-caught-error -- a blocked address is reworded above, and its own error left out on purpose
      throw new TypeError("fetch failed", { cause });
    }
    const answer = new Headers();
    for (const [name, value] of Object.entries(res.headers))
      for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value])
        answer.append(name, one);
    if (res.status < 200 || res.status > 599)
      throw new TypeError("fetch failed", { cause: new Error(`answered ${res.status}`) });
    const empty = res.status === 204 || res.status === 304;
    return new Response(empty ? null : new Uint8Array(res.body), {
      status: res.status,
      headers: answer,
    });
  };
}
