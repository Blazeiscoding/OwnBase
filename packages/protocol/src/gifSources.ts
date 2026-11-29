import type { GifPage, GifRating, GifResult } from "./gifs.js";
import { isGifMediaHost } from "./gifProviders.js";

/**
 * GIPHY's and KLIPY's search APIs (K21), kept out of protocol's main entry.
 * Their terms ask that searches and pictures go straight from each device,
 * with no server in between and nothing cached, so members' apps call them.
 * A workspace can choose to have its server call them instead, against those
 * terms, and the server then uses the same requests and readers.
 */
export type DeviceProvider = "giphy" | "klipy";

/** GIPHY refuses a search longer than this (414). */
export const GIPHY_WORDS_MAX = 50;

const GIPHY_RATING: Record<GifRating, string> = { g: "g", pg: "pg", "pg-13": "pg-13" };
/** KLIPY's content filter for each rating: `high` is G alone, `medium` adds PG, `low` PG-13. */
const KLIPY_FILTER: Record<GifRating, string> = { g: "high", pg: "medium", "pg-13": "low" };

export const DEVICE_SOURCES: Record<DeviceProvider, string> = { giphy: "GIPHY", klipy: "KLIPY" };

/** The request for one page of GIFs, as each provider's documents give it. */
export function deviceRequest(
  provider: DeviceProvider,
  { key, rating }: { key: string; rating: GifRating },
  words: string | null,
  pos: string | null,
  limit: number,
): string {
  if (provider === "giphy") {
    const url = new URL(`https://api.giphy.com/v1/gifs/${words === null ? "trending" : "search"}`);
    url.searchParams.set("api_key", key);
    if (words !== null) url.searchParams.set("q", words.slice(0, GIPHY_WORDS_MAX));
    url.searchParams.set("limit", String(limit));
    if (pos) url.searchParams.set("offset", pos);
    url.searchParams.set("rating", GIPHY_RATING[rating]);
    // GIFs fit for messages, without GIPHY's video clips.
    url.searchParams.set("bundle", "messaging_non_clips");
    return url.toString();
  }
  const url = new URL(
    `https://api.klipy.com/api/v1/${encodeURIComponent(key)}/gifs/${words === null ? "trending" : "search"}`,
  );
  if (words !== null) url.searchParams.set("q", words);
  url.searchParams.set("per_page", String(limit));
  if (pos) url.searchParams.set("page", pos);
  url.searchParams.set("content_filter", KLIPY_FILTER[rating]);
  url.searchParams.set("format_filter", "gif,webp");
  return url.toString();
}

interface Shown {
  url: string;
  width: number;
  height: number;
}

/** A rendition with an address on the provider's own servers and a sane size; GIPHY sends numbers as text. */
function shown(provider: DeviceProvider, value: unknown, field = "url"): Shown | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const url = v[field];
  const width = Number(v.width);
  const height = Number(v.height);
  if (typeof url !== "string" || url.length > 2048 || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !isGifMediaHost(provider, parsed.hostname)) return null;
  if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 4096)) return null;
  return { url, width: Math.round(width), height: Math.round(height) };
}

const notResults = (source: string) =>
  new Error(`${source} answered, but not with GIF results. Try again later.`);

/** A page of GIPHY's results: the message plays `downsized_medium`, the grid `fixed_width`. */
export function readGiphy(body: unknown): GifPage {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw notResults("GIPHY");
  const gifs: GifResult[] = [];
  for (const item of data) {
    if (typeof item !== "object" || item === null) continue;
    const { id, title, images } = item as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > 128) continue;
    const renditions = (images ?? {}) as Record<string, unknown>;
    const full =
      shown("giphy", renditions.downsized_medium) ??
      shown("giphy", renditions.downsized) ??
      shown("giphy", renditions.original);
    const preview =
      shown("giphy", renditions.fixed_width, "webp") ??
      shown("giphy", renditions.fixed_width) ??
      full;
    if (!full || !preview) continue;
    gifs.push({
      provider: "giphy",
      id,
      title: typeof title === "string" ? title.trim().slice(0, 200) : "",
      ...full,
      source: "GIPHY",
      preview,
    });
  }
  const paging = (body as { pagination?: Record<string, unknown> }).pagination ?? {};
  const offset = Number(paging.offset ?? 0);
  const count = Number(paging.count ?? data.length);
  const total = Number(paging.total_count ?? 0);
  const next = offset + count;
  return { gifs, next: count > 0 && next < total && next <= 4999 ? String(next) : null };
}

/** A page of KLIPY's results: the message plays the `md` GIF, the grid the `sm` one. */
export function readKlipy(body: unknown): GifPage {
  const page = (body as { data?: Record<string, unknown> } | null)?.data;
  if (!page || !Array.isArray(page.data)) throw notResults("KLIPY");
  const gifs: GifResult[] = [];
  for (const item of page.data as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { id, title, file, type } = item as Record<string, unknown>;
    // Advertisements come in the same list; a chat message holds only GIFs.
    if (type !== undefined && type !== "gif") continue;
    if ((typeof id !== "string" && typeof id !== "number") || String(id).length > 128) continue;
    const sizes = (file ?? {}) as Record<string, Record<string, unknown> | undefined>;
    const full = shown("klipy", sizes.md?.gif) ?? shown("klipy", sizes.hd?.gif);
    const preview =
      shown("klipy", sizes.sm?.webp) ??
      shown("klipy", sizes.sm?.gif) ??
      shown("klipy", sizes.xs?.gif) ??
      full;
    if (!full || !preview) continue;
    gifs.push({
      provider: "klipy",
      id: String(id),
      title: typeof title === "string" ? title.trim().slice(0, 200) : "",
      ...full,
      source: "KLIPY",
      preview,
    });
  }
  const current = Number(page.current_page ?? 1);
  return { gifs, next: page.has_next === true ? String(current + 1) : null };
}

/** Why a provider turned a request away, from its status, in plain words. */
export function deviceRefusal(status: number, source: string): string {
  if (status === 401 || status === 403)
    return `${source} refused the key. Check that you copied the whole key.`;
  if (status === 429)
    return `${source} says this key has made too many requests. Try again later, or ask ${source} to make it a production key.`;
  if (status === 414) return "That search is too long. Use fewer words.";
  return `${source} could not answer just now (error ${status}). Try again later.`;
}
