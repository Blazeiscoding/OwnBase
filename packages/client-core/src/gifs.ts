import {
  endpoints,
  type GifPage,
  type GifProvider,
  type GifRating,
  type GifSearches,
  type GifSettings,
  type GifSettingsBody,
  type GifTestResult,
} from "@ownbase/protocol";
import { searchesFromDevice } from "@ownbase/protocol/gifProviders";
import type { StoreApi } from "zustand/vanilla";
import { answerOf } from "./answers.js";
import { ApiError, type Api } from "./api.js";
import {
  DEVICE_SOURCES,
  deviceRefusal,
  deviceRequest,
  readGiphy,
  readKlipy,
  type DeviceProvider,
} from "@ownbase/protocol/gifSources";
import type { WorkspaceState } from "./workspaceState.js";
import type { WorkspaceClient } from "./workspace.js";

const searches = new WeakMap<WorkspaceClient, GifSearch>();

/**
 * The workspace's GIF search, made the first time it is wanted, so a client
 * that never opens the GIF picker or settings never loads it (K21).
 */
export function gifSearchFor(client: WorkspaceClient): GifSearch {
  let search = searches.get(client);
  if (!search) {
    search = new GifSearch(client.api, client.store);
    searches.set(client, search);
  }
  return search;
}

/** A page of GIFs, or why there is none, in words to show. */
export type GifAnswer = GifPage | { problem: string };

/** Results to a page. */
const PAGE_SIZE = 24;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * GIF search for this account (K21), wherever the workspace's provider has it
 * run: on the workspace's server for a Tenor-compatible service, or on this
 * device for GIPHY and KLIPY, whose terms ask for that, with the key the
 * server gives members. A workspace can have GIPHY and KLIPY searched by its
 * server too (K21b), and then this asks the server, as for Tenor-compatible.
 */
export class GifSearch {
  private key: { provider: GifProvider; key: Promise<string> } | null = null;

  constructor(
    private readonly api: Api,
    private readonly store: StoreApi<WorkspaceState>,
    private readonly fetcher: Fetch = (input, init) => fetch(input, init),
  ) {
    // A change to the workspace's GIF settings may bring a new key.
    store.subscribe((now, before) => {
      if (now.gifs !== before.gifs) this.forgetKey();
    });
  }

  /** GIFs for `words`, or what the provider says is popular now when there are none. */
  find(words: string, pos?: string, signal?: AbortSignal): Promise<GifAnswer> {
    const gifs = this.store.getState().gifs;
    if (!gifs) return Promise.resolve({ problem: "GIFs are turned off in this workspace." });
    const wanted = words.trim() || null;
    if (!searchesFromDevice(gifs))
      return this.fromServer(() =>
        this.api.call(endpoints.searchGifs, { query: { q: wanted ?? undefined, pos } }, { signal }),
      );
    const provider = gifs.provider as DeviceProvider;
    return this.keyFor(provider).then((key) =>
      typeof key === "string"
        ? this.fromDevice(provider, { key, rating: gifs.rating }, wanted, pos ?? null, signal)
        : key,
    );
  }

  /** Forgets the key, after the workspace changed its GIF settings. */
  forgetKey(): void {
    this.key = null;
  }

  /**
   * Settings' test button: one search with what the form says, from where
   * searches would run: GIPHY and KLIPY from this device, unless the form
   * routes them through the server; a Tenor-compatible service from the server.
   */
  async test(body: {
    provider: GifProvider;
    key?: string;
    address?: string;
    rating: GifRating;
    searches?: GifSearches;
  }): Promise<GifTestResult> {
    if (!searchesFromDevice({ provider: body.provider, searches: body.searches ?? "device" })) {
      const answer = await answerOf(() => this.api.call(endpoints.testGifSettings, { body }));
      return answer instanceof ApiError
        ? {
            ok: false,
            problem:
              answer.code === "confirm_cancelled"
                ? ""
                : "The test could not reach the workspace's server. Check your connection.",
          }
        : answer;
    }
    const provider = body.provider as DeviceProvider;
    let key = body.key?.trim();
    const now = this.store.getState().gifs;
    if (!key && now?.provider === provider && now.searches === "server")
      return {
        ok: false,
        problem: "The saved key stays on the server. Paste it again to test it from your device.",
      };
    if (!key && now?.provider === provider) {
      const kept = await this.keyFor(provider);
      if (typeof kept === "string") key = kept;
    }
    if (!key)
      return { ok: false, problem: `Enter the key from ${DEVICE_SOURCES[provider]} first.` };
    const found = await this.fromDevice(provider, { key, rating: body.rating }, "hello", null);
    if ("problem" in found) return { ok: false, problem: found.problem };
    if (found.gifs.length === 0)
      return {
        ok: false,
        problem: `${DEVICE_SOURCES[provider]} answered, but sent no GIFs for "hello". Check the key's settings with ${DEVICE_SOURCES[provider]}.`,
      };
    return { ok: true, count: found.gifs.length };
  }

  /** A search result's picture, through the workspace's server. */
  media(url: string, signal?: AbortSignal): Promise<Blob> {
    return this.api.callBytes(endpoints.gifMedia, { query: { url } }, { signal });
  }

  /** A sent GIF from a Tenor-compatible service, through the workspace's server. */
  messageGif(messageId: string, signal?: AbortSignal): Promise<Blob> {
    return this.api.callBytes(endpoints.messageGif, { params: { id: messageId } }, { signal });
  }

  settings(): Promise<GifSettings | ApiError> {
    return answerOf(async () => (await this.api.call(endpoints.gifSettings)).settings);
  }

  /** Keeps the settings; the workspace hears what changed. */
  save(body: GifSettingsBody): Promise<GifSettings | ApiError> {
    return answerOf(async () => {
      const { settings } = await this.api.call(endpoints.setGifSettings, { body });
      this.forgetKey();
      return settings;
    });
  }

  private keyFor(provider: GifProvider): Promise<string | { problem: string }> {
    if (this.key?.provider !== provider) {
      const key = this.api.call(endpoints.gifKey).then((answer) => answer.key);
      this.key = { provider, key };
      // A key that could not be had is asked for again next time.
      key.catch(() => {
        if (this.key?.key === key) this.key = null;
      });
    }
    return this.key.key.catch(() => ({
      problem: "GIFs could not be loaded. Check your connection and try again.",
    }));
  }

  private async fromServer(call: () => Promise<GifPage>): Promise<GifAnswer> {
    const answer = await answerOf(call);
    if (!(answer instanceof ApiError)) return answer;
    if (answer.status === 429)
      return { problem: "That's a lot of searches. Wait a moment, then try again." };
    if (answer.code === "gifs_off") return { problem: "GIFs are turned off in this workspace." };
    return { problem: "GIFs could not be loaded just now. Try again in a moment." };
  }

  private async fromDevice(
    provider: DeviceProvider,
    connection: { key: string; rating: GifRating },
    words: string | null,
    pos: string | null,
    signal?: AbortSignal,
  ): Promise<GifAnswer> {
    const source = DEVICE_SOURCES[provider];
    let response: Response;
    try {
      response = await this.fetcher(deviceRequest(provider, connection, words, pos, PAGE_SIZE), {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      return { problem: `${source} could not be reached. Check your connection and try again.` };
    }
    if (!response.ok) return { problem: deviceRefusal(response.status, source) };
    let body: unknown;
    try {
      body = await response.json();
    } catch (err) {
      if (signal?.aborted) throw err;
      return { problem: `${source} answered, but not with GIF results. Try again later.` };
    }
    try {
      return provider === "giphy" ? readGiphy(body) : readKlipy(body);
    } catch (err) {
      return { problem: (err as Error).message };
    }
  }
}
