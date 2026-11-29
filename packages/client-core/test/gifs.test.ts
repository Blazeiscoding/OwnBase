import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints, type GifResult } from "@ownbase/protocol";
import { Api, WorkspaceClient, type WorkspaceState } from "../src/index.js";
import { GifSearch, gifSearchFor } from "../src/gifs.js";
import { deviceRequest, readGiphy, readKlipy } from "@ownbase/protocol/gifSources";
import { storedPending } from "../src/outbox.js";
import { timelineMessages } from "../src/messageCache.js";

/**
 * GIF search on the client (K21): a Tenor-compatible service through the
 * workspace's server, GIPHY and KLIPY from this device with the key members
 * are given, as their terms ask, and a chosen GIF sent like any message.
 */
const KEY = "test-key-" + "a".repeat(8);

/** One result each, trimmed from the examples in GIPHY's and KLIPY's documents. */
const GIPHY_PAGE = {
  data: [
    {
      id: "YsTs5ltWtEhnq",
      title: "Happy Dancing GIF",
      url: "http://giphy.com/gifs/confused-flying-YsTs5ltWtEhnq",
      images: {
        fixed_width: {
          url: "https://media1.giphy.com/media/cZ7rmKfFYOvYI/200w.gif",
          width: "200",
          height: "125",
          webp: "https://media1.giphy.com/media/cZ7rmKfFYOvYI/200w.webp",
        },
        downsized_medium: {
          url: "https://media1.giphy.com/media/cZ7rmKfFYOvYI/giphy.gif",
          width: "320",
          height: "200",
          size: "32381",
        },
      },
    },
    // Not on GIPHY's servers: left out.
    {
      id: "elsewhere",
      title: "",
      images: { downsized_medium: { url: "https://example.org/x.gif", width: "1", height: "1" } },
    },
  ],
  pagination: { offset: 0, count: 2, total_count: 40 },
  meta: { status: 200, msg: "OK" },
};

const KLIPY_PAGE = {
  result: true,
  data: {
    data: [
      {
        id: 8041071659142944,
        slug: "hello-hi-662",
        title: "Hello",
        type: "gif",
        file: {
          hd: {
            gif: {
              url: "https://static.klipy.com/ii/935d/14/af/um0L4dFH.gif",
              width: 498,
              height: 498,
            },
          },
          md: {
            gif: {
              url: "https://static.klipy.com/ii/935d/14/af/md.gif",
              width: 320,
              height: 320,
            },
          },
          sm: {
            gif: {
              url: "https://static.klipy.com/ii/935d/14/af/y6iepZM7.gif",
              width: 220,
              height: 220,
            },
            webp: {
              url: "https://static.klipy.com/ii/935d/14/af/SE72470w.webp",
              width: 220,
              height: 220,
            },
          },
        },
      },
      { id: 1, type: "ad", title: "An advertisement" },
    ],
    current_page: 1,
    per_page: 24,
    has_next: true,
  },
};

describe("GIPHY and KLIPY, as a device calls them", () => {
  it("asks each for the rating, in its own words, and no more", () => {
    const giphy = new URL(deviceRequest("giphy", { key: KEY, rating: "pg-13" }, "cat", "24", 24));
    expect(giphy.origin + giphy.pathname).toBe("https://api.giphy.com/v1/gifs/search");
    expect(Object.fromEntries(giphy.searchParams)).toMatchObject({
      api_key: KEY,
      q: "cat",
      limit: "24",
      offset: "24",
      rating: "pg-13",
    });
    expect(
      new URL(deviceRequest("giphy", { key: KEY, rating: "g" }, null, null, 24)).pathname,
    ).toBe("/v1/gifs/trending");
    // GIPHY refuses words past 50 characters.
    expect(
      new URL(
        deviceRequest("giphy", { key: KEY, rating: "g" }, "a".repeat(80), null, 24),
      ).searchParams.get("q"),
    ).toHaveLength(50);

    const klipy = new URL(deviceRequest("klipy", { key: KEY, rating: "pg" }, "cat", "2", 24));
    expect(klipy.origin + klipy.pathname).toBe(`https://api.klipy.com/api/v1/${KEY}/gifs/search`);
    expect(Object.fromEntries(klipy.searchParams)).toMatchObject({
      q: "cat",
      per_page: "24",
      page: "2",
      content_filter: "medium",
    });
    expect(
      new URL(deviceRequest("klipy", { key: KEY, rating: "g" }, null, null, 24)).searchParams.get(
        "content_filter",
      ),
    ).toBe("high");
  });

  it("reads their answers into GIFs a message can hold", () => {
    expect(readGiphy(GIPHY_PAGE)).toEqual({
      gifs: [
        {
          provider: "giphy",
          id: "YsTs5ltWtEhnq",
          title: "Happy Dancing GIF",
          url: "https://media1.giphy.com/media/cZ7rmKfFYOvYI/giphy.gif",
          width: 320,
          height: 200,
          source: "GIPHY",
          preview: {
            url: "https://media1.giphy.com/media/cZ7rmKfFYOvYI/200w.webp",
            width: 200,
            height: 125,
          },
        },
      ],
      next: "2",
    });
    expect(readKlipy(KLIPY_PAGE)).toEqual({
      gifs: [
        {
          provider: "klipy",
          id: "8041071659142944",
          title: "Hello",
          url: "https://static.klipy.com/ii/935d/14/af/md.gif",
          width: 320,
          height: 320,
          source: "KLIPY",
          preview: {
            url: "https://static.klipy.com/ii/935d/14/af/SE72470w.webp",
            width: 220,
            height: 220,
          },
        },
      ],
      next: "2",
    });
    expect(() => readGiphy({ message: "Unauthorized" })).toThrow(
      "GIPHY answered, but not with GIF results. Try again later.",
    );
  });
});

let server: WorkspaceServer;
let fake: Server;
let fakeBase: string;
let base: string;
let dataDir: string;
let ownerToken: string;
let peerToken: string;

beforeAll(async () => {
  fake = createServer((req, res) => {
    const url = new URL(req.url ?? "/", fakeBase);
    // GIPHY's API, for a workspace whose server searches it.
    if (url.pathname === "/v1/gifs/search") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(GIPHY_PAGE));
      return;
    }
    if (url.pathname.startsWith("/media/")) {
      res.writeHead(200, { "content-type": "image/gif" });
      res.end(Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(64, 1)]));
      return;
    }
    const words = url.searchParams.get("q") ?? "trending";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        results: [1, 2, 3].map((n) => ({
          id: `${words}-${n}`,
          content_description: `${words} ${n}`,
          media_formats: {
            gif: { url: `${fakeBase}/media/${words}-${n}.gif`, dims: [300, 200] },
            tinygif: { url: `${fakeBase}/media/${words}-${n}-tiny.gif`, dims: [150, 100] },
          },
        })),
        next: "",
      }),
    );
  });
  await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
  fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-client-gifs-"));
  server = await createWorkspaceServer({
    dataDir,
    port: 0,
    host: "127.0.0.1",
    mdns: false,
    logger: false,
    rateLimits: false,
    gifTestBase: fakeBase,
  });
  base = `http://127.0.0.1:${server.port}`;
  ownerToken = (
    await new Api(base).register({ handle: "owner", displayName: "Owner", password: "password123" })
  ).token;
  peerToken = (
    await new Api(base).register({ handle: "peer", displayName: "Peer", password: "password123" })
  ).token;
});

afterAll(async () => {
  await server.stop();
  await new Promise((resolve) => fake.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
});

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, 5000);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

async function online(token: string) {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
  await client.loadTimeline(general.id);
  return { client, general };
}

describe("GIF search in a workspace", () => {
  it("hears GIFs turned on, offers /gif, and searches a Tenor-compatible service through the server", async () => {
    const { client, general } = await online(peerToken);
    expect(client.state.gifs).toBeNull();
    // Off, /gif is no command of the app's: the server says it is none.
    expect(client.send(general.id, "/gif cat").kind).toBe("command");
    expect(await gifSearchFor(client).find("cat")).toEqual({
      problem: "GIFs are turned off in this workspace.",
    });

    const owner = new GifSearch(new Api(base, ownerToken), client.store);
    const saved = await owner.save({
      provider: "tenor",
      key: KEY,
      address: "https://compat.gifbox.me/v2",
      rating: "g",
      loading: "proxy",
    });
    expect(saved).toMatchObject({ provider: "tenor", keys: { tenor: true } });
    const heard = await until(client, (s) => s.gifs !== null, "GIFs on");
    expect(heard.gifs).toEqual({
      provider: "tenor",
      source: "Gifbox",
      searches: "device",
      loading: "proxy",
      rating: "g",
    });
    await until(client, (s) => s.commands.some((c) => c.command === "gif"), "/gif offered");
    expect(client.send(general.id, "/gif cat")).toEqual({
      kind: "in_app",
      name: "gif",
      args: "cat",
    });

    const page = await gifSearchFor(client).find("cat");
    expect("gifs" in page && page.gifs.map((g) => g.id)).toEqual(["cat-1", "cat-2", "cat-3"]);
    const trending = await gifSearchFor(client).find("  ");
    expect("gifs" in trending && trending.gifs[0]!.id).toBe("trending-1");
    expect(await owner.test({ provider: "tenor", rating: "g" })).toEqual({ ok: true, count: 3 });
  });

  it("sends a chosen GIF like any message, and keeps it through a restart of the outbox", async () => {
    const { client, general } = await online(peerToken);
    await until(client, (s) => s.gifs !== null, "GIFs on");
    const page = (await gifSearchFor(client).find("dog")) as { gifs: GifResult[] };
    const { preview: _preview, source: _source, ...choice } = page.gifs[0]!;
    const answer = client.send(general.id, "", { gif: choice });
    expect(answer.kind).toBe("queued");
    const shown = await until(
      client,
      (s) => timelineMessages(s, general.id).some((m) => m.gif?.id === "dog-1"),
      "the GIF in the timeline",
    );
    expect(timelineMessages(shown, general.id).find((m) => m.gif)!.gif).toEqual({
      ...choice,
      title: "dog 1",
      source: "Gifbox",
    });
    // A GIF waiting to send is kept with the rest of the outbox.
    const kept = storedPending({
      nonce: "n",
      channelId: general.id,
      threadRootId: null,
      gif: choice,
      text: "",
      userId: "u",
      createdAt: 1,
      attachments: [],
    });
    expect(kept.gif).toEqual(choice);
  });

  it("searches GIPHY from this device with the key members are given", async () => {
    const owner = new Api(base, ownerToken);
    await owner.call(endpoints.setGifSettings, {
      body: { provider: "giphy", key: KEY, rating: "pg", loading: "proxy" },
    });
    const { client } = await online(peerToken);
    await until(client, (s) => s.gifs?.provider === "giphy", "GIPHY on");
    const asked: string[] = [];
    const search = new GifSearch(new Api(base, peerToken), client.store, async (url, init) => {
      asked.push(url);
      expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
      if (new URL(url).searchParams.get("api_key") !== KEY)
        return new Response("{}", { status: 401 });
      return Response.json(GIPHY_PAGE);
    });
    const page = await search.find("cat");
    expect("gifs" in page && page.gifs[0]!.id).toBe("YsTs5ltWtEhnq");
    expect(new URL(asked[0]!).host).toBe("api.giphy.com");
    expect(new URL(asked[0]!).searchParams.get("rating")).toBe("pg");
    // A key typed in settings is tried as it would be used, from here.
    expect(
      await search.test({ provider: "giphy", key: "test-key-" + "b".repeat(8), rating: "g" }),
    ).toEqual({
      ok: false,
      problem: "GIPHY refused the key. Check that you copied the whole key.",
    });
    expect(await search.test({ provider: "giphy", rating: "g" })).toEqual({ ok: true, count: 1 });
  });

  it("asks the server, never GIPHY or for the key, once the workspace routes GIPHY through it", async () => {
    const { client } = await online(peerToken);
    const owner = new GifSearch(new Api(base, ownerToken), client.store);
    const saved = await owner.save({
      provider: "giphy",
      key: KEY,
      rating: "pg",
      loading: "proxy",
      searches: "server",
    });
    expect(saved).toMatchObject({ provider: "giphy", searches: "server" });
    await until(client, (s) => s.gifs?.searches === "server", "GIPHY through the server");
    expect(client.state.gifs).toMatchObject({ provider: "giphy", loading: "proxy" });
    const search = new GifSearch(new Api(base, peerToken), client.store, async (url) => {
      throw new Error(`asked ${url} from the device`);
    });
    const page = await search.find("cat");
    expect("gifs" in page && page.gifs.map((g) => [g.id, g.source])).toEqual([
      ["YsTs5ltWtEhnq", "GIPHY"],
    ]);
    // The test runs where searches will: on the server, with the kept key.
    expect(await owner.test({ provider: "giphy", rating: "g", searches: "server" })).toEqual({
      ok: true,
      count: 1,
    });
    // From this device, the saved key cannot be had.
    expect(await search.test({ provider: "giphy", rating: "g", searches: "device" })).toEqual({
      ok: false,
      problem: "The saved key stays on the server. Paste it again to test it from your device.",
    });
  });
});
