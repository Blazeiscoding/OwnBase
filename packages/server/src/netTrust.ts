import { isIP } from "node:net";

/**
 * What the server may believe about where a request came from.
 *
 * A `Host` header is written by whoever made the request, and so are all the
 * `X-Forwarded-*` headers. They are useful when a reverse proxy in front of
 * this server sets them and nothing else can, and worthless otherwise, because
 * anyone can send them. The functions here are the parts of that judgement that
 * do not need a live request, so they can be tested on their own.
 */

/**
 * Where this server is, according to the connection the request arrived on.
 *
 * This is the socket's own local address and port, which the client cannot
 * change by sending a different header. On a machine serving a LAN it is the
 * interface the client actually reached, which is the useful answer as well as
 * the safe one.
 */
export function originFromConnection(
  address: string | undefined,
  port: number | undefined,
): string {
  const host = (address ?? "127.0.0.1").replace(/^::ffff:/, "");
  // A bare IPv6 address has to be bracketed before it can sit in a URL.
  const authority = host.includes(":") ? `[${host}]` : host;
  return port ? `http://${authority}:${port}` : `http://${authority}`;
}

/**
 * Whether an `Origin` header names this same server on the loopback interface.
 *
 * This is what separates a person's own machine from a web page that person is
 * merely visiting. A command line request carries no `Origin` at all; a browser
 * always sends one on a write, and a page served from anywhere else names that
 * somewhere else. Both the host and the port have to match, so another service
 * on the same machine does not count as this one.
 */
export function isLoopbackOrigin(origin: string, port: number | undefined): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/^::ffff:/, "");
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "::1") return false;
  const originPort = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return originPort === port;
}

/** The first value of a header a proxy may have appended to. */
export function firstHeaderValue(raw: string | string[] | undefined): string {
  return (
    String(raw ?? "")
      .split(",")[0]
      ?.trim() ?? ""
  );
}

export interface ClientAddressHeaders {
  readonly [name: string]: string | string[] | undefined;
  readonly "cf-connecting-ip"?: string | string[];
  readonly "x-forwarded-for"?: string | string[];
}

/** A valid IP in one stable form, or null rather than an attacker-chosen key. */
function normalizedIp(raw: string | undefined): string | null {
  const value = (raw ?? "").trim().replace(/^::ffff:/i, "");
  return isIP(value) ? value.toLowerCase() : null;
}

function isLoopbackAddress(address: string): boolean {
  if (address === "::1") return true;
  if (isIP(address) !== 4) return false;
  return address.split(".")[0] === "127";
}

/**
 * What sits in front of this server, as far as the address of a caller goes.
 * - "none": nothing; only the socket peer is believed.
 * - "cloudflared": the desktop's cloudflared connector, over loopback.
 * - "forwarded": a reverse proxy on this machine (`--trust-proxy`, such as
 *   Caddy), which writes the caller's address at the end of X-Forwarded-For.
 */
export type ClientProxy = "none" | "cloudflared" | "forwarded";

/**
 * The address used for unauthenticated rate limits.
 *
 * Normally only the socket peer is believed. Behind a proxy on this machine
 * every caller would then share 127.0.0.1's allowance, so a loopback peer's
 * forwarded address is believed instead, as `proxy` says. A LAN peer's
 * forwarded headers stay untrusted in every mode.
 */
export function resolveClientAddress(
  remoteAddress: string | undefined,
  headers: ClientAddressHeaders,
  proxy: ClientProxy = "none",
): string {
  const peer = normalizedIp(remoteAddress) ?? "unknown";
  if (proxy === "none" || !isLoopbackAddress(peer)) return peer;

  // Cloudflare owns this header at its edge, so prefer it to the conventional
  // forwarding chain. Duplicate/comma-separated values are ambiguous and are
  // deliberately rejected rather than becoming attacker-selected bucket keys.
  // Only cloudflared's own path: a proxy such as Caddy passes the header
  // through as the caller sent it, so believing it there would let anyone
  // pick a fresh allowance on every request.
  if (proxy === "cloudflared") {
    const cloudflareRaw = headers["cf-connecting-ip"];
    const cloudflare =
      typeof cloudflareRaw === "string" && !cloudflareRaw.includes(",")
        ? normalizedIp(cloudflareRaw)
        : null;
    if (cloudflare) return cloudflare;
  }

  // The trusted proxy is the rightmost hop in X-Forwarded-For. Choosing that
  // value keeps an earlier, client-supplied entry from deciding the identity.
  const forwardedRaw = headers["x-forwarded-for"];
  const forwarded = Array.isArray(forwardedRaw) ? forwardedRaw.join(",") : forwardedRaw;
  const lastHop = forwarded?.split(",").at(-1);
  return normalizedIp(lastHop) ?? peer;
}
