import type { FastifyRequest } from "fastify";
import { parsePublicUrl, parseTrustedProxies } from "../config.js";
import {
  type ClientProxy,
  firstHeaderValue,
  isLoopbackOrigin,
  normalizedIp,
  originFromConnection,
  resolveClientAddress,
  type TrustedProxies,
} from "../netTrust.js";

/** Headers only something in front of this server writes. */
const FORWARDED = [
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "cf-connecting-ip",
];

/** Where requests come from and how this server is addressed, as the host has said. */
export class Network {
  private publicUrlNow: string | undefined;
  private trustLoopbackProxy = false;
  private readonly trustProxy: boolean;
  /** `--trusted-proxies`, which replaces `--trust-proxy`'s loopback-only rule. */
  private readonly trustedProxies: TrustedProxies | undefined;

  constructor(opts: {
    publicUrl?: string;
    trustProxy?: boolean;
    trustedProxies?: string | readonly string[];
  }) {
    this.publicUrlNow =
      opts.publicUrl === undefined ? undefined : parsePublicUrl(opts.publicUrl, "publicUrl");
    this.trustedProxies =
      opts.trustedProxies === undefined
        ? undefined
        : parseTrustedProxies(opts.trustedProxies, "trustedProxies");
    this.trustProxy = opts.trustProxy === true || this.trustedProxies !== undefined;
  }

  publicUrl(): string | undefined {
    return this.publicUrlNow;
  }

  /** Checked before anything changes, so a refused address leaves the old one. */
  setPublicUrl(url: string | null): void {
    this.publicUrlNow = url === null ? undefined : parsePublicUrl(url, "publicUrl");
  }

  setTrustLoopbackProxy(enabled: boolean): void {
    if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean");
    this.trustLoopbackProxy = enabled;
  }

  /**
   * The address a request came from, as the limiter keys on it. The desktop's
   * cloudflared path keeps its own rules; `--trust-proxy` believes only the
   * end of X-Forwarded-For, which the proxy writes, and `--trusted-proxies`
   * the rightmost entry that is not one of its proxies. Every address-keyed
   * limit, HTTP and socket alike, asks here.
   */
  callerAddress(req: Pick<FastifyRequest, "socket" | "headers">): string {
    return resolveClientAddress(req.socket.remoteAddress, req.headers, this.proxy());
  }

  /**
   * As `callerAddress`, but an IPv6 caller by its /48, which one customer may
   * hold whole: 65,536 /64s, each otherwise a fresh allowance. Only for a key
   * that names an account too, where grouping that many callers costs the
   * others nothing.
   */
  callerNetwork(req: Pick<FastifyRequest, "socket" | "headers">): string {
    return resolveClientAddress(req.socket.remoteAddress, req.headers, this.proxy(), 48);
  }

  private proxy(): ClientProxy {
    if (this.trustLoopbackProxy) return "cloudflared";
    return this.trustedProxies ?? (this.trustProxy ? "forwarded" : "none");
  }

  /** Whether the connection is from a `--trusted-proxies` proxy, or any peer without that list. */
  private fromTrustedProxy(req: Pick<FastifyRequest, "socket">): boolean {
    if (!this.trustedProxies) return true;
    const peer = normalizedIp(req.socket.remoteAddress);
    return peer !== null && this.trustedProxies.has(peer);
  }

  /** Whatever the client called itself. Shown back to its owner, never trusted. */
  deviceName(req: FastifyRequest): string {
    return String(req.headers["user-agent"] ?? "").slice(0, 200);
  }

  /**
   * Whether this request came from the machine running the server.
   *
   * Behind a reverse proxy every request arrives from loopback, which would
   * hand the local bypass to the whole internet. So a request that shows any
   * sign of having been forwarded is never local, and neither is any request to
   * a server configured with a public URL.
   *
   * Arriving from loopback is not on its own proof that the person running this
   * machine meant it. A web page they merely visited can have their browser
   * post to localhost, and that request arrives from loopback like any other —
   * which, while a workspace still has no owner, would let that page claim it
   * without the claim code. A command line request carries no `Origin`; a
   * browser always sends one on a write, and a page served from anywhere else
   * names that somewhere else. So an `Origin` is required to be this same
   * server, if it is there at all.
   */
  isLocalRequest(req: FastifyRequest): boolean {
    if (this.publicUrlNow) return false;
    if (FORWARDED.some((name) => req.headers[name] !== undefined)) return false;
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin && !isLoopbackOrigin(origin, req.socket.localPort)) {
      return false;
    }
    const ip = (req.ip || "").replace(/^::ffff:/, "");
    return ip === "127.0.0.1" || ip === "::1";
  }

  /**
   * How this server is addressed from outside, for the URLs we hand to apps.
   *
   * These become a `response_url`, which carries a token and which an app posts
   * its reply to. Building one from the `Host` header meant whoever sent the
   * request chose where that reply went: a forged header pointed the app at
   * somewhere else entirely, and sent the token with it. So the configured
   * public URL is used when there is one, forwarded headers only when a proxy
   * has been declared, and otherwise the address the connection actually
   * arrived on, which no header can change. With `--trusted-proxies` the
   * forwarded headers count only on a connection from one of those proxies.
   */
  requestOrigin(req: FastifyRequest): string {
    if (this.publicUrlNow) return this.publicUrlNow;
    if (this.trustProxy && this.fromTrustedProxy(req)) {
      const proto = firstHeaderValue(req.headers["x-forwarded-proto"]) || "http";
      const host =
        firstHeaderValue(req.headers["x-forwarded-host"]) || firstHeaderValue(req.headers.host);
      if (host) return `${proto}://${host}`;
    }
    return originFromConnection(req.socket.localAddress, req.socket.localPort);
  }
}

export function bearerToken(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return null;
}
