import {
  endpoints,
  GIF_PROVIDERS,
  type GifChoice,
  type GifPage,
  type GifProvider,
  type GifRating,
  type GifSettings,
  type GifsOn,
  type GifTestResult,
  type MessageGif,
} from "@ownbase/protocol";
import {
  GIF_PROVIDER_NAMES,
  isGifMediaHost,
  searchesFromDevice,
} from "@ownbase/protocol/gifProviders";
import { deviceRefusal, deviceRequest, readGiphy, readKlipy } from "@ownbase/protocol/gifSources";
import type { FastifyReply } from "fastify";
import { requireVisibleMessage, type ServerContext } from "../core/context.js";
import type { StoredGifs } from "../core/settings.js";
import { HttpError } from "../httpError.js";
import { imageTypeOf } from "../imageSize.js";
import { getFromUrl, isPrivateAddress, OutboundError } from "../outbound.js";
import { GifCache } from "./cache.js";
import {
  ProviderProblem,
  readAddress,
  readTenor,
  refusalWords,
  tenorRequest,
  tenorSource,
  unreachableWords,
  type GifKind,
  type TenorConnection,
} from "./tenor.js";

/**
 * A provider this server searches: a Tenor-compatible service always, GIPHY
 * or KLIPY when the workspace has chosen to route them here (K21b).
 */
interface ServerSearch {
  provider: GifProvider;
  key: string;
  rating: GifRating;
  /** The Tenor-compatible service's address; null for GIPHY and KLIPY. */
  address: string | null;
}

/** Results kept for each search: ten minutes, which Gifbox's terms (a day) allow. */
const RESULTS_MS = 10 * 60_000;
/** Pictures kept, for scrolling back and for a GIF many people are reading at once. */
const MEDIA_MS = 60 * 60_000;
const MEDIA_CACHE_BYTES = 64 * 1024 * 1024;
/** The largest picture the server passes on. A message plays the service's smaller copy. */
export const GIF_MEDIA_MAX = 8 * 1024 * 1024;
/** Results to a page, and to the settings' test. */
const PAGE_SIZE = 24;
const PROVIDER_TIMEOUT_MS = 8000;
const MEDIA_TIMEOUT_MS = 20000;
/** Hosts a service's results may name for its pictures, kept while its settings stand. */
const MEDIA_HOSTS_MAX = 64;

const isLoopback = (address: string) =>
  address === "::1" || address.startsWith("127.") || address === "::ffff:127.0.0.1";

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Whether GIFs are on: a provider chosen, its key kept and, for a
 * Tenor-compatible one, its address. An isolated copy calls nothing outside.
 */
export function gifsLive(gifs: StoredGifs, isolated = false): boolean {
  if (isolated || !gifs.provider || !gifs.keys[gifs.provider]) return false;
  return gifs.provider !== "tenor" || !!gifs.address;
}

/**
 * GIF search (K21). Off until an owner or admin chooses a provider and gives
 * its key. GIPHY and KLIPY are searched by each member's device, with the key
 * this hands to members, because their terms forbid a server in between. A
 * Tenor-compatible service is searched here, with a key no client ever sees:
 * readers' addresses and what they type never reach it, and its pictures come
 * through this server too, unless the workspace has them load straight from it.
 * An owner or admin may have GIPHY or KLIPY searched here the same way, which
 * goes against their terms (K21b); their key then never leaves this server.
 */
export function registerGifs(ctx: ServerContext) {
  const { opts, store, settings, gateway, route, ration, lifecycle } = ctx;
  // Tests, which can reach no provider, point every one at a fake on this machine.
  const testBase = opts.gifTestBase ? new URL(opts.gifTestBase) : null;
  const blocked = testBase
    ? (address: string) => !isLoopback(address) && isPrivateAddress(address)
    : undefined;

  const results = new GifCache<GifPage>({ ttlMs: RESULTS_MS, maxEntries: 500 });
  const media = new GifCache<{ bytes: Buffer; type: string }>({
    ttlMs: MEDIA_MS,
    maxEntries: 1000,
    maxBytes: MEDIA_CACHE_BYTES,
    sizeOf: (m) => m.bytes.length,
  });
  /** The hosts the service's own answers named for pictures: the only ones passed on. */
  const mediaHosts = new Set<string>();
  const seen = (host: string) => {
    if (mediaHosts.size < MEDIA_HOSTS_MAX) mediaHosts.add(host);
  };

  const stored = (): StoredGifs => settings.get("gifs");

  const live = (gifs: StoredGifs) => gifsLive(gifs, opts.isolated);

  /** The search this server makes for the workspace, or null while devices make it or GIFs are off. */
  const searchOf = (gifs: StoredGifs): ServerSearch | null => {
    const provider = gifs.provider;
    if (!live(gifs) || !provider) return null;
    if (searchesFromDevice({ provider, searches: gifs.searches })) return null;
    return { provider, key: gifs.keys[provider]!, rating: gifs.rating, address: gifs.address };
  };

  const tenorOf = (search: ServerSearch): TenorConnection => ({
    address: search.address ?? "",
    key: search.key,
    rating: search.rating,
    testBase,
  });

  const nameOf = (provider: GifProvider, address: string | null): string =>
    provider === "tenor" ? tenorSource(address ?? "") : GIF_PROVIDER_NAMES[provider];

  const sourceOf = (gifs: StoredGifs): string => nameOf(gifs.provider!, gifs.address);

  /** In tests, a request for GIPHY's or KLIPY's servers goes to the fake instead, its path kept. */
  const toTest = (url: string): string => {
    if (!testBase) return url;
    const target = new URL(url);
    target.protocol = testBase.protocol;
    target.host = testBase.host;
    return target.toString();
  };

  /** What everyone signed in is told: never a key. */
  const onFrom = (gifs: StoredGifs): GifsOn | null => {
    if (!live(gifs)) return null;
    const provider = gifs.provider!;
    const loading =
      provider === "tenor"
        ? gifs.loading
        : searchesFromDevice({ provider, searches: gifs.searches })
          ? "direct"
          : "proxy";
    return {
      provider,
      source: sourceOf(gifs),
      searches: gifs.searches,
      loading,
      rating: gifs.rating,
    };
  };

  const view = (gifs: StoredGifs): GifSettings => ({
    provider: gifs.provider,
    keys: Object.fromEntries(GIF_PROVIDERS.map((p) => [p, !!gifs.keys[p]])) as GifSettings["keys"],
    address: gifs.address,
    rating: gifs.rating,
    loading: gifs.loading,
    searches: gifs.searches,
  });

  const off = () => new HttpError(404, "gifs_off", "GIFs are turned off in this workspace.");

  /** The provider this server searches now; refused while each device searches it. */
  const requireServerSearch = (): ServerSearch => {
    const gifs = stored();
    const search = searchOf(gifs);
    if (search) return search;
    if (!live(gifs)) throw off();
    throw new HttpError(
      409,
      "gif_not_allowed",
      `${sourceOf(gifs)} is searched from each device, as its terms ask.`,
    );
  };

  /** One call to the provider, its answer read into results; a failure says why in plain words. */
  const ask = async (
    search: ServerSearch,
    kind: GifKind,
    words: string | null,
    pos: string | null,
  ): Promise<GifPage> => {
    const { provider } = search;
    const source = nameOf(provider, search.address);
    const request =
      provider === "tenor"
        ? tenorRequest(tenorOf(search), kind, words, pos, PAGE_SIZE)
        : toTest(deviceRequest(provider, search, kind === "search" ? words : null, pos, PAGE_SIZE));
    let answer;
    try {
      answer = await getFromUrl(request, {
        accept: "application/json",
        maxBytes: 2 * 1024 * 1024,
        timeoutMs: PROVIDER_TIMEOUT_MS,
        // A service answers where it was asked; one sent elsewhere is not followed.
        maxRedirects: 0,
        signal: lifecycle.signal,
        blocked,
      });
    } catch (err) {
      throw new ProviderProblem(unreachableWords(err, source));
    }
    if (answer.status < 200 || answer.status > 299)
      throw new ProviderProblem(
        provider === "tenor"
          ? refusalWords(answer.status, source)
          : deviceRefusal(answer.status, source),
      );
    let body: unknown;
    try {
      body = JSON.parse(answer.body.toString("utf8"));
    } catch {
      throw new ProviderProblem(
        `${source} answered, but not with GIF results. Check the address and try again.`,
      );
    }
    if (provider === "tenor") return readTenor(body, source, seen);
    let found: GifPage;
    try {
      found = provider === "giphy" ? readGiphy(body) : readKlipy(body);
    } catch (err) {
      throw new ProviderProblem((err as Error).message);
    }
    // The readers keep only addresses on the provider's own servers.
    for (const gif of found.gifs)
      for (const url of [gif.url, gif.preview.url]) seen(new URL(url).hostname.toLowerCase());
    return found;
  };

  const page = async (
    search: ServerSearch,
    kind: GifKind,
    words: string | null,
    pos: string | null,
  ): Promise<GifPage> => {
    // Kept ten minutes for GIPHY and KLIPY too, though their terms forbid it:
    // the workspace has already chosen to set those terms aside, and every
    // search spends the one key's hourly limit.
    const key = JSON.stringify([
      search.provider,
      search.address,
      search.rating,
      kind,
      words?.toLowerCase().replace(/\s+/g, " ") ?? null,
      pos,
    ]);
    try {
      return await results.through(key, () => ask(search, kind, words, pos));
    } catch (err) {
      if (!(err instanceof ProviderProblem)) throw err;
      ctx.log.warn({ problem: err.message }, "a GIF search failed");
      throw new HttpError(
        502,
        "gif_provider_failed",
        "GIFs could not be loaded just now. Try again in a moment.",
      );
    }
  };

  /** A picture from the provider's servers, kept a while; `allowHost` decides which servers. */
  const picture = (url: string, allowHost: (host: string) => boolean, provider: GifProvider) =>
    media.through(url, async () => {
      let answer;
      try {
        answer = await getFromUrl(provider === "tenor" ? url : toTest(url), {
          accept: "image/gif,image/webp;q=0.9",
          maxBytes: GIF_MEDIA_MAX,
          timeoutMs: MEDIA_TIMEOUT_MS,
          maxRedirects: 2,
          allowHost,
          signal: lifecycle.signal,
          blocked,
        });
      } catch (err) {
        if (err instanceof OutboundError && err.code === "too_large")
          throw new HttpError(413, "too_large", "That GIF is too large to show.");
        if (err instanceof OutboundError && err.code === "blocked_host")
          throw new HttpError(403, "gif_not_allowed", "That picture is not from a GIF service.");
        throw new HttpError(502, "gif_provider_failed", "The GIF could not be loaded just now.");
      }
      if (answer.status < 200 || answer.status > 299)
        throw new HttpError(502, "gif_provider_failed", "The GIF could not be loaded just now.");
      const type = imageTypeOf(answer.body);
      if (type !== "image/gif" && type !== "image/webp")
        throw new HttpError(502, "gif_provider_failed", "The service did not send a GIF.");
      return { bytes: answer.body, type };
    });

  const sendPicture = (reply: FastifyReply, found: { bytes: Buffer; type: string }) =>
    reply
      .header("content-type", found.type)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("content-length", String(found.bytes.length))
      .send(found.bytes);

  const servesMedia = (host: string) =>
    mediaHosts.has(host) || (testBase !== null && host === testBase.hostname);

  route(endpoints.searchGifs, async ({ user: me, query }) => {
    const search = requireServerSearch();
    ration("gifSearch", me.id);
    const words = query.q || null;
    return page(search, words ? "search" : "trending", words, query.pos ?? null);
  });

  route(endpoints.gifKey, async ({ reply }) => {
    reply.header("cache-control", "no-store");
    const gifs = stored();
    const provider = gifs.provider;
    if (!live(gifs) || !provider) throw off();
    if (provider === "tenor")
      throw new HttpError(409, "gif_not_allowed", "This workspace's server searches for GIFs.");
    if (!searchesFromDevice({ provider, searches: gifs.searches }))
      throw new HttpError(
        409,
        "gif_not_allowed",
        `This workspace searches ${GIF_PROVIDER_NAMES[provider]} through its server, so the key stays there.`,
      );
    return { key: gifs.keys[provider]! };
  });

  route(endpoints.gifMedia, async ({ reply, user: me, query }) => {
    const search = requireServerSearch();
    const host = hostOf(query.url);
    if (!host || !servesMedia(host))
      throw new HttpError(
        403,
        "gif_not_allowed",
        "That picture is not from the workspace's GIF service.",
      );
    ration("gifMedia", me.id);
    return sendPicture(reply, await picture(query.url, servesMedia, search.provider));
  });

  route(endpoints.messageGif, async ({ reply, user: me, params }) => {
    const message = requireVisibleMessage(store, params.id, me);
    const gif = message.gif;
    if (!gif) throw new HttpError(404, "not_found", "That message has no GIF.");
    const own = hostOf(gif.url);
    const fromWhereSent = () =>
      new HttpError(404, "not_found", "This GIF loads from where it was sent.");
    if (opts.isolated || !own) throw fromWhereSent();
    const provider = gif.provider;
    let allowHost: (host: string) => boolean;
    if (provider === "tenor") {
      // Checked against the service's servers when it was sent, and held to
      // that host still, whatever the workspace uses now.
      allowHost = (host) => host === own;
    } else {
      // GIPHY's and KLIPY's terms forbid passing their pictures on: only a
      // workspace that chose to have this server search them gets that.
      const gifs = stored();
      if (!live(gifs) || gifs.searches !== "server" || !isGifMediaHost(provider, own))
        throw fromWhereSent();
      allowHost = (host) => isGifMediaHost(provider, host) || host === testBase?.hostname;
    }
    ration("gifMedia", me.id);
    return sendPicture(reply, await picture(gif.url, allowHost, provider));
  });

  route(endpoints.gifSettings, async ({ reply }) => {
    reply.header("cache-control", "no-store");
    return { settings: view(stored()) };
  });

  route(endpoints.setGifSettings, async ({ user: me, body }) => {
    const before = stored();
    const keys = { ...before.keys };
    const keyChanged = !!body.provider && body.key !== undefined;
    if (body.provider && body.key !== undefined) {
      if (body.key) keys[body.provider] = body.key;
      else delete keys[body.provider];
    }
    let address = before.address;
    if (body.address !== undefined) {
      address = body.address || null;
      const checked = address ? readAddress(address) : null;
      if (checked && "problem" in checked)
        throw new HttpError(400, "gif_setup_incomplete", checked.problem);
    }
    if (body.provider && !keys[body.provider])
      throw new HttpError(
        400,
        "gif_setup_incomplete",
        `Enter the key from ${body.provider === "tenor" ? "the service" : GIF_PROVIDER_NAMES[body.provider]} first.`,
      );
    if (body.provider === "tenor" && !address)
      throw new HttpError(
        400,
        "gif_setup_incomplete",
        "Enter the service's address, starting with https://.",
      );
    const next: StoredGifs = {
      provider: body.provider,
      keys,
      address,
      rating: body.rating,
      loading: body.loading,
      searches: body.searches ?? before.searches,
    };
    store.transaction(() => {
      settings.set("gifs", next);
      store.audit.record({
        actorId: me.id,
        action: "workspace.gifs_changed",
        targetType: "workspace",
        targetId: null,
        // Never the key itself: only whether one was given.
        details: {
          provider: next.provider,
          rating: next.rating,
          loading: next.loading,
          searches: next.searches,
          keyChanged,
        },
      });
    });
    results.clear();
    if (
      next.address !== before.address ||
      next.provider !== before.provider ||
      next.searches !== before.searches
    )
      mediaHosts.clear();
    const nowOn = onFrom(next);
    // A new key is news too: devices searching GIPHY or KLIPY ask for it again.
    if (JSON.stringify(onFrom(before)) !== JSON.stringify(nowOn) || keyChanged)
      gateway.tellEveryone({ type: "workspace.gifs", gifs: nowOn });
    return { settings: view(next) };
  });

  /** The settings' test: one search for "hello", and what happened in plain words. */
  const tryOnce = async (search: ServerSearch): Promise<GifTestResult> => {
    if (opts.isolated)
      return {
        ok: false,
        problem: "This copy of the workspace does not contact anything outside it.",
      };
    const source = nameOf(search.provider, search.address);
    try {
      const found = await ask(search, "search", "hello", null);
      if (found.gifs.length === 0)
        return {
          ok: false,
          problem: `${source} answered, but sent no GIFs for "hello". Check the key's settings with ${source}.`,
        };
      return { ok: true, count: found.gifs.length };
    } catch (err) {
      if (err instanceof ProviderProblem) return { ok: false, problem: err.message };
      throw err;
    }
  };

  route(endpoints.testGifSettings, async ({ user: me, body }): Promise<GifTestResult> => {
    ration("gifSearch", me.id);
    const kept = stored();
    if (body.provider !== "tenor") {
      const name = GIF_PROVIDER_NAMES[body.provider];
      if ((body.searches ?? kept.searches) !== "server")
        return { ok: false, problem: `${name} is tested from your device, as its terms ask.` };
      const key = body.key || kept.keys[body.provider];
      if (!key) return { ok: false, problem: `Enter the key from ${name} first.` };
      return tryOnce({ provider: body.provider, key, rating: body.rating, address: null });
    }
    const key = body.key || kept.keys.tenor;
    if (!key) return { ok: false, problem: "Enter the key from the service first." };
    const address = body.address || kept.address;
    if (!address)
      return { ok: false, problem: "Enter the service's address, starting with https://." };
    const checked = readAddress(address);
    if ("problem" in checked) return { ok: false, problem: checked.problem };
    return tryOnce({ provider: "tenor", key, rating: body.rating, address });
  });

  /**
   * A GIF a person sends, checked to come from the workspace's provider now:
   * an address on its servers. Gives what the message keeps, with the name
   * its attribution line gives.
   */
  const checkSent = (choice: GifChoice): MessageGif => {
    const gifs = stored();
    if (!live(gifs)) throw off();
    const host = hostOf(choice.url);
    const fromProvider =
      choice.provider === gifs.provider &&
      !!host &&
      (testBase !== null && host === testBase.hostname
        ? true
        : choice.provider === "tenor"
          ? mediaHosts.has(host)
          : isGifMediaHost(choice.provider, host));
    if (!fromProvider)
      throw new HttpError(
        400,
        "gif_not_allowed",
        "That GIF is not from the workspace's GIF provider. Choose another.",
      );
    return {
      provider: choice.provider,
      id: choice.id,
      title: choice.title.trim(),
      url: choice.url,
      width: choice.width,
      height: choice.height,
      source: sourceOf(gifs),
    };
  };

  return {
    snapshot: () => ({ gifs: onFrom(stored()) }),
    checkSent,
  };
}

export type Gifs = ReturnType<typeof registerGifs>;
