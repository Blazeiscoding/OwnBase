/*
 * GIF search (K21): off until an owner or admin chooses a provider and gives
 * its key. A sent GIF keeps what it needs to play after the workspace changes
 * provider or turns GIFs off.
 *
 * Where searches run follows each provider's terms. GIPHY's and KLIPY's
 * ask that each device call them and load their pictures, and forbid
 * proxying and caching (KLIPY unless it agrees in writing), so their key goes
 * to members' apps, which search them directly. A Tenor-compatible service
 * such as Gifbox allows a server to call it, so there the server makes every
 * search with a key no client sees, keeps results ten minutes, and can pass
 * the pictures on so the service never sees readers' addresses.
 */

/**
 * The services GIFs can come from. `tenor` is any service that answers as
 * Tenor's v2 API did, at an address the admin types: Google closed Tenor's own
 * API to other apps in 2026, and KLIPY and others offer that shape.
 */
export const GIF_PROVIDERS = ["giphy", "klipy", "tenor"] as const;
export type GifProvider = (typeof GIF_PROVIDERS)[number];

export const isGifProvider = (value: unknown): value is GifProvider =>
  (GIF_PROVIDERS as readonly unknown[]).includes(value);

/** Whether a provider's terms have each device search it, with the key, rather than the server. */
export const searchesFromDevice = (provider: GifProvider): boolean => provider !== "tenor";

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

/** The most a GIF may be rated, on the scale of US films; each provider's own scale is mapped to it. */
export const GIF_RATINGS = ["g", "pg", "pg-13"] as const;
export type GifRating = (typeof GIF_RATINGS)[number];

/**
 * How readers' devices get the pictures: through the workspace's server, so
 * the provider never sees their addresses, or straight from the provider.
 */
export const GIF_LOADING = ["proxy", "direct"] as const;
export type GifLoading = (typeof GIF_LOADING)[number];

/** The longest search a person can type. */
export const GIF_QUERY_MAX = 100;
/** The longest key or address an admin can give. */
export const GIF_KEY_MAX = 200;
export const GIF_ADDRESS_MAX = 500;

/** A GIF as a message holds it. */
export interface MessageGif {
  provider: GifProvider;
  /** The provider's own id for it. */
  id: string;
  /** What the provider calls it; may be empty. */
  title: string;
  /** Where it plays from, on the provider's servers. */
  url: string;
  width: number;
  height: number;
  /**
   * The name its attribution line gives, as its provider's terms ask, kept
   * with the message so the line stays right after a change of provider.
   */
  source: string;
}

/** What a person sends to post a GIF; the server adds `source`. */
export type GifChoice = Omit<MessageGif, "source">;

/** One search result: the GIF a message would hold, and a smaller copy for the picker. */
export interface GifResult extends MessageGif {
  preview: { url: string; width: number; height: number };
}

/** A page of results, and where the next one starts, if there is one. */
export interface GifPage {
  gifs: GifResult[];
  next: string | null;
}

/** What every member knows while GIFs are on: who supplies them and how pictures load. */
export interface GifsOn {
  provider: GifProvider;
  source: string;
  /** Always `direct` for GIPHY and KLIPY, whose terms forbid passing pictures on. */
  loading: GifLoading;
  /** The most a GIF may be rated; devices searching GIPHY or KLIPY ask for no more. */
  rating: GifRating;
}

/** Workspace settings → GIFs, as the owner and admins see them. Keys are never sent back. */
export interface GifSettings {
  /** Null while GIFs are off. */
  provider: GifProvider | null;
  /** Which providers have a key kept on the server. */
  keys: Record<GifProvider, boolean>;
  /** The Tenor-compatible service's address, or null when none was given. */
  address: string | null;
  rating: GifRating;
  loading: GifLoading;
}

/** What the settings' test button heard: results, or why there were none, in plain words. */
export type GifTestResult = { ok: true; count: number } | { ok: false; problem: string };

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
