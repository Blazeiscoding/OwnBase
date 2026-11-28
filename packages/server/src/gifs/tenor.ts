import type { GifPage, GifRating, GifResult } from "@ownbase/protocol";
import { OutboundError } from "../outbound.js";

/**
 * A service that answers as Tenor's v2 API did (K21): `/search` and
 * `/featured` under the address the admin types, such as Gifbox's
 * `https://compat.gifbox.me/v2`. Google closed Tenor's own API to other apps
 * on 30 June 2026; services offering its shape remain.
 */

/** A provider's answer could not be used; the words say why, for the person who set it up. */
export class ProviderProblem extends Error {}

export interface TenorConnection {
  /** The address up to and including `/v2`, as the admin typed it. */
  address: string;
  key: string;
  rating: GifRating;
  /** For tests: where every request goes instead, path kept. */
  testBase: URL | null;
}

export type GifKind = "search" | "trending";

/**
 * Tenor's content filter for each rating. Its levels include those below:
 * `high` is G alone, `medium` G and PG, `low` G, PG and PG-13.
 */
const CONTENT_FILTER: Record<GifRating, string> = { g: "high", pg: "medium", "pg-13": "low" };

/**
 * Hosts whose own terms say how to reach them, for an address typed as a
 * Tenor-compatible one: Tenor's closed API, and two providers whose terms
 * ask each device to call them.
 */
const REFUSED_HOSTS: [suffix: string, problem: string][] = [
  [
    "tenor.googleapis.com",
    "Tenor's own API closed on 30 June 2026. Enter the address of another service that answers the same way.",
  ],
  [
    "klipy.com",
    "KLIPY's terms ask apps to search KLIPY from each device. Choose KLIPY as the provider instead.",
  ],
  [
    "giphy.com",
    "GIPHY's terms ask apps to search GIPHY from each device. Choose GIPHY as the provider instead.",
  ],
];

const onHost = (host: string, suffix: string) => host === suffix || host.endsWith(`.${suffix}`);

/** The address as the server will call it, or what is wrong with it in plain words. */
export function readAddress(text: string): { url: URL } | { problem: string } {
  const whole =
    "That address does not work. Enter the service's whole address, starting with https://.";
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return { problem: whole };
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
    return { problem: whole };
  const host = url.hostname.toLowerCase();
  for (const [suffix, problem] of REFUSED_HOSTS) if (onHost(host, suffix)) return { problem };
  url.search = "";
  url.hash = "";
  return { url };
}

/** What the attribution line calls the service: Gifbox by its name, any other by its host. */
export function tenorSource(address: string): string {
  const parsed = readAddress(address);
  if (!("url" in parsed)) return "GIF service";
  const host = parsed.url.hostname.toLowerCase();
  if (onHost(host, "gifbox.me")) return "Gifbox";
  return host.replace(/^(api|compat|www)\./, "");
}

/** The request for one page of GIFs: `/search` with words, `/featured` without. */
export function tenorRequest(
  connection: TenorConnection,
  kind: GifKind,
  words: string | null,
  pos: string | null,
  limit: number,
): string {
  const parsed = readAddress(connection.address);
  if (!("url" in parsed)) throw new ProviderProblem(parsed.problem);
  const base = parsed.url;
  if (connection.testBase) {
    base.protocol = connection.testBase.protocol;
    base.host = connection.testBase.host;
  }
  const url = new URL(
    `${base.pathname.replace(/\/+$/, "")}/${kind === "search" ? "search" : "featured"}`,
    base,
  );
  url.searchParams.set("key", connection.key);
  if (words !== null) url.searchParams.set("q", words);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("contentfilter", CONTENT_FILTER[connection.rating]);
  url.searchParams.set("media_filter", "gif,mediumgif,tinygif,nanogif");
  if (pos) url.searchParams.set("pos", pos);
  return url.toString();
}

interface MediaObject {
  url?: unknown;
  dims?: unknown;
}

/** One of a result's formats, when it has a usable address and size. */
function format(value: unknown): { url: string; width: number; height: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { url, dims } = value as MediaObject;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 2048) return null;
  if (!URL.canParse(url) || !Array.isArray(dims) || dims.length < 2) return null;
  const [width, height] = dims as unknown[];
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 4096)) return null;
  return { url, width: Math.round(width), height: Math.round(height) };
}

/**
 * A page of results from a Tenor-shaped answer. A result with no GIF in it
 * (a service may offer some only as video) is left out. Each address's host
 * is handed to `seen`, as the servers this provider's pictures come from.
 */
export function readTenor(body: unknown, source: string, seen: (host: string) => void): GifPage {
  if (typeof body !== "object" || body === null || !Array.isArray((body as any).results))
    throw new ProviderProblem(
      `${source} answered, but not with GIF results. Check the address and try again.`,
    );
  const { results, next } = body as { results: unknown[]; next?: unknown };
  const gifs: GifResult[] = [];
  for (const item of results) {
    if (typeof item !== "object" || item === null) continue;
    const { id, title, content_description, media_formats } = item as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 128) continue;
    const formats = (media_formats ?? {}) as Record<string, unknown>;
    const shown = format(formats.mediumgif) ?? format(formats.gif);
    const preview = format(formats.tinygif) ?? format(formats.nanogif) ?? shown;
    if (!shown || !preview) continue;
    for (const url of [shown.url, preview.url]) seen(new URL(url).hostname.toLowerCase());
    const words =
      (typeof title === "string" && title.trim()) ||
      (typeof content_description === "string" && content_description.trim()) ||
      "";
    gifs.push({
      provider: "tenor",
      id,
      title: words.slice(0, 200),
      ...shown,
      source,
      preview,
    });
  }
  const more = typeof next === "string" && next !== "" && next !== "0" ? next.slice(0, 200) : null;
  return { gifs, next: gifs.length > 0 ? more : null };
}

/** Why a provider turned a request away, from its status, in plain words. */
export function refusalWords(status: number, source: string): string {
  if (status === 401 || status === 403)
    return `${source} refused the key. Check that you copied the whole key.`;
  if (status === 429) return `${source} says this key has made too many requests. Try again later.`;
  if (status === 404)
    return `${source} has nothing at that address. Check the address, up to and including /v2.`;
  if (status === 400) return `${source} did not accept the request. Check the key and the address.`;
  return `${source} could not answer just now (error ${status}). Try again later.`;
}

/** Why the server could not reach a provider at all, in plain words. */
export function unreachableWords(err: unknown, source: string): string {
  if (err instanceof OutboundError) {
    if (err.code === "blocked_host")
      return "That address is on a private network. The server never contacts private addresses for GIFs.";
    if (err.code === "timeout") return `${source} did not answer in time. Try again later.`;
    if (err.code === "too_large") return `${source} sent more than a page of results.`;
  }
  return `The server could not reach ${source}. Check the address and the server's internet connection.`;
}
