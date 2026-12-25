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
export function normalizedIp(raw: string | undefined): string | null {
  const value = (raw ?? "").trim().replace(/^::ffff:/i, "");
  return isIP(value) ? value.toLowerCase() : null;
}

/** An IPv6 address's eight 16-bit groups. `address` is one isIP accepted. */
function ipv6Groups(address: string): number[] {
  let text = address.replace(/%.*$/, "");
  // A dotted IPv4 tail (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) is the last two groups.
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    text = `${text.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const parse = (part: string) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const front = parse(head);
  const back = parse(tail ?? "");
  const zeros = tail === undefined ? [] : new Array<number>(8 - front.length - back.length).fill(0);
  return [...front, ...zeros, ...back];
}

/**
 * The key an address is rationed under. An IPv4 address is its own key. An
 * IPv6 one is keyed on its /64, the smallest block a provider hands one
 * customer: one machine can take any address in it, so keying on the full
 * address would give it 2^64 separate allowances. `ipv6Prefix` can ask for the
 * /48 instead. An IPv4 address written as IPv6 (::ffff:a.b.c.d) is keyed as IPv4.
 */
function limitKey(address: string, ipv6Prefix: 48 | 64): string {
  if (isIP(address) !== 6) return address;
  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const [hi, lo] = groups.slice(6) as [number, number];
    return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }
  return `${groups
    .slice(0, ipv6Prefix / 16)
    .map((group) => group.toString(16))
    .join(":")}::/${ipv6Prefix}`;
}

function isLoopbackAddress(address: string): boolean {
  if (address === "::1") return true;
  if (isIP(address) !== 4) return false;
  return address.split(".")[0] === "127";
}

/** An address as one 128-bit number, IPv4 as IPv4-mapped IPv6 (::ffff:a.b.c.d). */
function addressBits(address: string): bigint {
  if (isIP(address) === 4) {
    const [a, b, c, d] = address.split(".").map(Number) as [number, number, number, number];
    return (0xffffn << 32n) | BigInt(((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
  }
  return ipv6Groups(address).reduce((bits, group) => (bits << 16n) | BigInt(group), 0n);
}

interface AddressRange {
  readonly base: bigint;
  /** Leading bits that have to match, out of 128. */
  readonly bits: number;
}

/** What `--trusted-proxies` takes by name, beside addresses and ranges. */
const NAMED_RANGES: Readonly<Record<string, readonly string[]>> = {
  loopback: ["127.0.0.0/8", "::1/128"],
  // RFC 1918 and IPv6 unique local addresses, where Docker, Kubernetes and a
  // home or office network put a proxy, and loopback.
  private: ["127.0.0.0/8", "::1/128", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"],
};

/**
 * The proxies whose `X-Forwarded-For` the server believes, by address or range
 * (`--trusted-proxies`). Build one with `parseTrustedProxies`, which says what
 * is wrong with a list it cannot read.
 */
export class TrustedProxies {
  private constructor(private readonly ranges: readonly AddressRange[]) {}

  /**
   * Reads a list of addresses (192.0.2.7, 2001:db8::7), ranges (10.0.0.0/8,
   * fd00::/8) and the names in NAMED_RANGES, split by commas or spaces. An
   * IPv4 address may be written as IPv6 (::ffff:10.0.0.0/104). Throws a
   * RangeError naming the first entry it cannot read.
   */
  static parse(raw: string | readonly string[]): TrustedProxies {
    const entries = (typeof raw === "string" ? [raw] : raw)
      .flatMap((part) => part.split(/[\s,]+/))
      .filter(Boolean);
    if (entries.length === 0)
      throw new RangeError("needs at least one address or range, such as 172.16.0.0/12");
    const ranges = entries.flatMap((entry) =>
      (NAMED_RANGES[entry.toLowerCase()] ?? [entry]).map((text) => parseRange(text, entry)),
    );
    return new TrustedProxies(ranges);
  }

  /** Whether `address`, one `normalizedIp` gave, is in one of the ranges. */
  has(address: string): boolean {
    const bits = addressBits(address);
    return this.ranges.some((range) => sameNetwork(bits, range.base, range.bits));
  }
}

function parseRange(text: string, entry: string): AddressRange {
  const slash = text.indexOf("/");
  const address = slash < 0 ? text : text.slice(0, slash);
  const prefix = slash < 0 ? undefined : text.slice(slash + 1);
  const family = isIP(address);
  // A zone (fe80::1%eth0) names this machine's interface, not an address.
  if (family === 0 || address.includes("%"))
    throw new RangeError(
      `has "${entry}", which is not an address, a range such as 10.0.0.0/8, or one of ${Object.keys(NAMED_RANGES).join(", ")}`,
    );
  const most = family === 4 ? 32 : 128;
  if (prefix !== undefined && !/^\d{1,3}$/.test(prefix))
    throw new RangeError(`has "${entry}", whose prefix length is not a number from 0 to ${most}`);
  const length = prefix === undefined ? most : Number(prefix);
  if (length > most)
    throw new RangeError(`has "${entry}", whose prefix length is not a number from 0 to ${most}`);
  if (length === 0)
    throw new RangeError(
      `has "${entry}", which would let any caller name any address; list your proxy's address or subnet instead`,
    );
  const base = addressBits(address);
  // IPv4 sits at the end of ::ffff:0:0/96, so its prefix counts from there. An
  // address with host bits set (172.18.0.1/16, as `ip addr` prints it) is its
  // network: the bits past the prefix are never compared.
  const bits = family === 4 ? 96 + length : length;
  // An IPv6 range shorter than /96 that holds ::ffff:0:0/96 holds every IPv4
  // address: ::ffff:10.0.0.0/8 is ::/8, not 10.0.0.0/8.
  if (family === 6 && bits < 96 && sameNetwork(base, IPV4_MAPPED, bits))
    throw new RangeError(
      `has "${entry}", which holds every IPv4 address; write an IPv4 range as IPv4 (10.0.0.0/8) or add 96 to its prefix (::ffff:10.0.0.0/104)`,
    );
  return { base, bits };
}

/** ::ffff:0.0.0.0, where IPv4 addresses sit when written as IPv6. */
const IPV4_MAPPED = 0xffffn << 32n;

function sameNetwork(a: bigint, b: bigint, bits: number): boolean {
  return a >> BigInt(128 - bits) === b >> BigInt(128 - bits);
}

/**
 * What sits in front of this server, as far as the address of a caller goes.
 * - "none": nothing; only the socket peer is believed.
 * - "cloudflared": the desktop's cloudflared connector, over loopback.
 * - "forwarded": a reverse proxy on this machine (`--trust-proxy`, such as
 *   Caddy), which writes the caller's address at the end of X-Forwarded-For.
 * - TrustedProxies: proxies at these addresses (`--trusted-proxies`), such as
 *   Caddy in another container on Docker's network, each of which adds the
 *   address it was reached from to the end of X-Forwarded-For.
 */
export type ClientProxy = "none" | "cloudflared" | "forwarded" | TrustedProxies;

/**
 * The key unauthenticated rate limits ration a caller under: its address, or
 * for IPv6 the /64, or the prefix asked for, the address is in (see limitKey).
 *
 * Normally only the socket peer is believed. Behind a proxy every caller
 * would then share the proxy's allowance, so a trusted proxy's forwarded
 * address is believed instead, as `proxy` says: from a loopback peer, or from
 * a peer in the ranges `--trusted-proxies` names. Any other peer's forwarded
 * headers stay untrusted.
 */
export function resolveClientAddress(
  remoteAddress: string | undefined,
  headers: ClientAddressHeaders,
  proxy: ClientProxy = "none",
  ipv6Prefix: 48 | 64 = 64,
): string {
  const address = callerIp(remoteAddress, headers, proxy);
  return address === "unknown" ? address : limitKey(address, ipv6Prefix);
}

function callerIp(
  remoteAddress: string | undefined,
  headers: ClientAddressHeaders,
  proxy: ClientProxy,
): string {
  const peer = normalizedIp(remoteAddress) ?? "unknown";
  if (proxy instanceof TrustedProxies) return lastUntrustedHop(peer, headers, proxy);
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

/**
 * The caller behind a chain of trusted proxies. Each proxy adds the address it
 * was reached from to the end of X-Forwarded-For, so reading from the right,
 * past every hop that is itself a trusted proxy, the first one that is not is
 * where the request came from. Everything left of it was written by that
 * caller and proves nothing. A peer that is not a trusted proxy is the caller
 * itself, whatever it sent.
 */
function lastUntrustedHop(
  peer: string,
  headers: ClientAddressHeaders,
  trusted: TrustedProxies,
): string {
  if (peer === "unknown" || !trusted.has(peer)) return peer;
  const forwardedRaw = headers["x-forwarded-for"];
  const forwarded = Array.isArray(forwardedRaw) ? forwardedRaw.join(",") : forwardedRaw;
  const hops = forwarded?.split(",") ?? [];
  let nearest = peer;
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = normalizedIp(hops[i]);
    // Something a trusted proxy passed on that is not an address ("unknown",
    // a typo): stop at that proxy rather than read on into the caller's part.
    if (!hop) return nearest;
    if (!trusted.has(hop)) return hop;
    nearest = hop;
  }
  // Trusted all the way: a request from the proxies' own network.
  return nearest;
}
