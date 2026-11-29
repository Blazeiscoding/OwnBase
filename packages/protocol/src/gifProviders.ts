/*
 * GIF rules the server and the GIF parts of the app share (K21), kept out of
 * protocol's main entry so the app's first download does not carry them:
 * only the GIF picker, /gif, a GIF in a message and settings use them.
 */
import type { GifProvider, GifsOn, MessageGif } from "./gifs.js";

/**
 * Whether each device searches the provider in use, with the key, rather than
 * the server: GIPHY and KLIPY, as their terms ask, unless the workspace has
 * chosen to route them through its server.
 */
export const searchesFromDevice = (gifs: Pick<GifsOn, "provider" | "searches">): boolean =>
  gifs.provider !== "tenor" && gifs.searches === "device";

/**
 * The servers GIPHY's and KLIPY's pictures come from, as their documents
 * name them. A GIF from either must have an address on one of these; the
 * apps' content security policy lets pictures load from them and no others.
 */
export const GIF_MEDIA_HOSTS = {
  giphy: { suffix: ".giphy.com" },
  klipy: { hosts: ["static.klipy.com", "static1.klipy.com", "static2.klipy.com"] },
} as const;

/** Whether `host` serves GIPHY's or KLIPY's pictures. */
export function isGifMediaHost(provider: "giphy" | "klipy", host: string): boolean {
  const known = GIF_MEDIA_HOSTS[provider];
  const name = host.toLowerCase();
  return "suffix" in known
    ? name.endsWith(known.suffix)
    : (known.hosts as readonly string[]).includes(name);
}

/** What each provider is called in settings. */
export const GIF_PROVIDER_NAMES: Record<GifProvider, string> = {
  giphy: "GIPHY",
  klipy: "KLIPY",
  tenor: "Tenor-compatible service",
};

/**
 * How big a GIF is drawn in a conversation: its own size, made smaller to fit
 * 320 by 280 pixels, never larger.
 */
export function gifDisplaySize(gif: { width: number; height: number }) {
  const scale = Math.min(1, 320 / gif.width, 280 / gif.height);
  return { width: Math.round(gif.width * scale), height: Math.round(gif.height * scale) };
}

/**
 * The attribution line under a GIF: "via GIPHY". Each provider's terms ask
 * for its name to be shown with what it supplied.
 */
export const gifAttribution = (gif: Pick<MessageGif, "source">): string => `via ${gif.source}`;
