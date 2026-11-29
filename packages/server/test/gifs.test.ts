import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import {
  PROTOCOL_VERSION,
  type GifResult,
  type Message,
  type ReadySnapshot,
  type ServerToClient,
} from "@ownbase/protocol";
import { GIF_MEDIA_HOSTS } from "@ownbase/protocol/gifProviders";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import { CONTENT_SECURITY_POLICY } from "../src/securityHeaders.js";
import { GIF_MEDIA_MAX } from "../src/gifs/feature.js";
import type { Limits } from "../src/limits.js";

/**
 * GIF search on the server (K21). No provider can be reached and no key held
 * here, so a fake that answers as a Tenor-compatible service does stands in,
 * and `gifTestBase` points the server at it.
 */
let server: WorkspaceServer;
let base: string;
let root: string;
let owner: { token: string; id: string };
let peer: { token: string; id: string };
let general: string;
const sockets: WebSocket[] = [];

const KEY = "test-key-" + "a".repeat(8);
const OTHER_KEY = "test-key-" + "b".repeat(8);
const ADDRESS = "https://compat.gifbox.me/v2";

/** A GIF's first bytes, and enough after them to be a picture. */
const GIF_BYTES = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.alloc(200, 1)]);

let fake: Server;
let fakeBase: string;
let asked: URL[];

/** Answers as a Tenor-compatible service: results whose pictures are on the fake itself. */
function startFake(): Promise<void> {
  asked = [];
  fake = createServer((req, res) => {
    const url = new URL(req.url ?? "/", fakeBase);
    asked.push(url);
    if (url.pathname.startsWith("/media/")) {
      if (url.pathname === "/media/huge.gif") {
        res.writeHead(200, { "content-type": "image/gif" });
        res.end(Buffer.concat([GIF_BYTES, Buffer.alloc(GIF_MEDIA_MAX, 2)]));
        return;
      }
      res.writeHead(200, { "content-type": "image/gif" });
      res.end(GIF_BYTES);
      return;
    }
    if (url.searchParams.get("key") !== KEY) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: 401, message: "API key not valid" } }));
      return;
    }
    const words = url.searchParams.get("q") ?? "trending";
    const result = (n: number) => ({
      id: `${words}-${n}`,
      title: "",
      content_description: `${words} number ${n}`,
      media_formats: {
        mediumgif: { url: `${fakeBase}/media/${words}-${n}.gif`, dims: [320, 240], size: 1000 },
        tinygif: { url: `${fakeBase}/media/${words}-${n}-tiny.gif`, dims: [160, 120], size: 300 },
      },
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ results: [result(1), result(2)], next: "2" }));
  });
  return new Promise((resolve) =>
    fake.listen(0, "127.0.0.1", () => {
      fakeBase = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
      resolve();
    }),
  );
}

async function start(extra: { rateLimits?: Partial<Limits> | false; testBase?: boolean } = {}) {
  server = await createWorkspaceServer({
    dataDir: root,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: extra.rateLimits ?? false,
    ...(extra.testBase === false ? {} : { gifTestBase: fakeBase }),
  });
  base = `http://127.0.0.1:${server.port}`;
}

async function request(path: string, auth: string | null, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = response.headers.get("content-type") ?? "";
  const raw = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    type,
    raw,
    body: type.startsWith("application/json") ? (JSON.parse(raw.toString("utf8")) as any) : raw,
  };
}

const get = (path: string, auth: string) => request(path, auth, undefined, "GET");

const register = async (handle: string) => {
  const res = await request("/api/auth/register", null, {
    handle,
    displayName: handle,
    password: "password123",
  });
  return { token: res.body.token as string, id: res.body.user.id as string };
};

const settingsFor = (body: Record<string, unknown>) =>
  request(
    "/api/admin/workspace/gifs",
    owner.token,
    { rating: "pg", loading: "proxy", ...body },
    "PUT",
  );

const turnOnTenor = async () => {
  const res = await settingsFor({ provider: "tenor", key: KEY, address: ADDRESS });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
};

async function listen(token: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return frames;
}

const snapshotOf = (frames: ServerToClient[]): ReadySnapshot =>
  frames.find((f) => f.type === "ready") as ReadySnapshot;

const sendGif = (auth: string, gif: Partial<GifResult>, text = "") =>
  request(`/api/channels/${general}/messages`, auth, {
    text,
    gif: {
      provider: gif.provider,
      id: gif.id,
      title: gif.title,
      url: gif.url,
      width: gif.width,
      height: gif.height,
    },
  });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ownbase-gifs-"));
  await startFake();
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.stop();
  await new Promise((resolve) => fake.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

async function setUp(extra: Parameters<typeof start>[0] = {}) {
  await start(extra);
  owner = await register("owner");
  peer = await register("peer");
  general = server.store.channels.byName("general")!.id;
}

describe("GIF search", () => {
  it("is off until an owner or admin chooses a provider and gives its key", async () => {
    await setUp();
    expect(snapshotOf(await listen(peer.token)).gifs).toBeNull();
    const searched = await get("/api/gifs?q=cat", peer.token);
    expect(searched.status).toBe(404);
    expect(searched.body.error).toBe("gifs_off");
    const commands = (await get("/api/commands", peer.token)).body.commands as {
      command: string;
    }[];
    expect(commands.map((c) => c.command)).not.toContain("gif");

    // A member cannot turn it on, and a provider needs its key.
    const asPeer = await request(
      "/api/admin/workspace/gifs",
      peer.token,
      { provider: "giphy", key: KEY, rating: "g", loading: "proxy" },
      "PUT",
    );
    expect(asPeer.status).toBe(403);
    const noKey = await settingsFor({ provider: "klipy" });
    expect(noKey.status).toBe(400);
    expect(noKey.body.message).toBe("Enter the key from KLIPY first.");
  });

  it("keeps the key on the server: settings say only that one is set, and nothing tells it", async () => {
    await setUp();
    const frames = await listen(peer.token);
    const saved = await turnOnTenor();
    expect(saved.body.settings).toEqual({
      provider: "tenor",
      keys: { giphy: false, klipy: false, tenor: true },
      address: ADDRESS,
      rating: "pg",
      loading: "proxy",
    });
    expect(saved.raw.toString()).not.toContain(KEY);
    const read = await get("/api/admin/workspace/gifs", owner.token);
    expect(read.raw.toString()).not.toContain(KEY);

    await expect
      .poll(() => frames.some((f) => f.type === "ephemeral" && f.event.type === "workspace.gifs"))
      .toBe(true);
    expect(JSON.stringify(frames)).not.toContain(KEY);
    const later = await listen(peer.token);
    expect(snapshotOf(later).gifs).toEqual({
      provider: "tenor",
      source: "Gifbox",
      loading: "proxy",
      rating: "pg",
    });
    expect(JSON.stringify(later)).not.toContain(KEY);
    // The server searches a Tenor-compatible service: no device is given its key.
    expect((await get("/api/gifs/key", peer.token)).status).toBe(409);
    // Searches and results carry no key either.
    const found = await get("/api/gifs?q=cat", peer.token);
    expect(found.raw.toString()).not.toContain(KEY);
    // Nor does the audit record of the change.
    expect(JSON.stringify(server.store.audit.list({ limit: 50 }))).not.toContain(KEY);
  });

  it("searches with the workspace's key and rating, and keeps each page ten minutes", async () => {
    await setUp();
    await turnOnTenor();
    const first = await get("/api/gifs?q=cat", peer.token);
    expect(first.status).toBe(200);
    expect(first.body.next).toBe("2");
    expect(first.body.gifs[0]).toEqual({
      provider: "tenor",
      id: "cat-1",
      title: "cat number 1",
      url: `${fakeBase}/media/cat-1.gif`,
      width: 320,
      height: 240,
      source: "Gifbox",
      preview: { url: `${fakeBase}/media/cat-1-tiny.gif`, width: 160, height: 120 },
    });
    const call = asked.find((u) => u.pathname === "/v2/search")!;
    expect(call.searchParams.get("key")).toBe(KEY);
    expect(call.searchParams.get("q")).toBe("cat");
    expect(call.searchParams.get("contentfilter")).toBe("medium");

    // The same words again, by anyone, in any case: the kept page, no call.
    const calls = asked.length;
    expect((await get("/api/gifs?q=CAT", owner.token)).body).toEqual(first.body);
    expect(asked.length).toBe(calls);

    // Trending is the service's featured list.
    expect((await get("/api/gifs", peer.token)).body.gifs[0].id).toBe("trending-1");
    expect(asked.at(-1)!.pathname).toBe("/v2/featured");

    // A new rating is a new search.
    await settingsFor({ provider: "tenor", rating: "g" });
    await get("/api/gifs?q=cat", peer.token);
    expect(asked.at(-1)!.searchParams.get("contentfilter")).toBe("high");
  });

  it("limits how often each member searches", async () => {
    await setUp({ rateLimits: { gifSearch: { burst: 2, perMinute: 1 } } });
    await turnOnTenor();
    expect((await get("/api/gifs?q=a", peer.token)).status).toBe(200);
    expect((await get("/api/gifs?q=b", peer.token)).status).toBe(200);
    const third = await get("/api/gifs?q=c", peer.token);
    expect(third.status).toBe(429);
    // Someone else's searches are their own.
    expect((await get("/api/gifs?q=c", owner.token)).status).toBe(200);
  });

  it("passes on pictures from the service's own servers only, and none too large", async () => {
    await setUp();
    await turnOnTenor();
    const { gifs } = (await get("/api/gifs?q=cat", peer.token)).body as { gifs: GifResult[] };
    const media = (url: string) =>
      get(`/api/gifs/media?url=${encodeURIComponent(url)}`, peer.token);

    const shown = await media(gifs[0]!.preview.url);
    expect(shown.status).toBe(200);
    expect(shown.type).toBe("image/gif");
    expect(shown.raw.equals(GIF_BYTES)).toBe(true);
    // Kept: a second reader costs the service nothing.
    const calls = asked.length;
    await media(gifs[0]!.preview.url);
    expect(asked.length).toBe(calls);

    for (const elsewhere of ["https://example.org/cat.gif", "http://169.254.169.254/latest"]) {
      const refused = await media(elsewhere);
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe("gif_not_allowed");
    }
    const huge = await media(`${fakeBase}/media/huge.gif`);
    expect(huge.status).toBe(413);
    expect(huge.body.error).toBe("too_large");
  });

  it("tells the settings' test button plainly whether the service answered", async () => {
    await setUp();
    const test = (body: Record<string, unknown>) =>
      request("/api/admin/workspace/gifs/test", owner.token, {
        provider: "tenor",
        rating: "g",
        address: ADDRESS,
        ...body,
      });
    expect((await test({ key: KEY })).body).toEqual({ ok: true, count: 2 });
    expect((await test({ key: OTHER_KEY })).body).toEqual({
      ok: false,
      problem: "Gifbox refused the key. Check that you copied the whole key.",
    });
    expect((await test({ key: KEY, address: "https://tenor.googleapis.com/v2" })).body).toEqual({
      ok: false,
      problem:
        "Tenor's own API closed on 30 June 2026. Enter the address of another service that answers the same way.",
    });
    expect((await test({ key: KEY, address: "not an address" })).body.ok).toBe(false);
    // GIPHY's terms have it tested from the admin's own device.
    expect((await test({ provider: "giphy", key: KEY })).body).toEqual({
      ok: false,
      problem: "GIPHY is tested from your device, as its terms ask.",
    });
  });

  it("never reaches a private address, whatever the admin types", async () => {
    await setUp({ testBase: false });
    const tested = await request("/api/admin/workspace/gifs/test", owner.token, {
      provider: "tenor",
      rating: "g",
      key: KEY,
      address: fakeBase + "/v2",
    });
    expect(tested.body).toEqual({
      ok: false,
      problem:
        "That address is on a private network. The server never contacts private addresses for GIFs.",
    });
    expect(asked).toEqual([]);
  });

  it("sends a GIF that plays for its readers, with its attribution, after GIFs are off", async () => {
    await setUp();
    await turnOnTenor();
    const { gifs } = (await get("/api/gifs?q=cat", peer.token)).body as { gifs: GifResult[] };
    const sent = await sendGif(peer.token, gifs[0]!);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    const message = sent.body.message as Message;
    expect(message.text).toBe("");
    expect(message.gif).toEqual({
      provider: "tenor",
      id: "cat-1",
      title: "cat number 1",
      url: `${fakeBase}/media/cat-1.gif`,
      width: 320,
      height: 240,
      source: "Gifbox",
    });

    // One not from the service's servers is refused.
    const forged = await sendGif(peer.token, { ...gifs[0]!, url: "https://example.org/x.gif" });
    expect(forged.status).toBe(400);
    expect(forged.body.error).toBe("gif_not_allowed");

    // Off: no more can be sent, but the one sent plays on, through the server.
    await settingsFor({ provider: null });
    expect((await sendGif(peer.token, gifs[1]!)).body.error).toBe("gifs_off");
    const history = await get(`/api/channels/${general}/messages`, owner.token);
    expect(history.body.messages.find((m: Message) => m.id === message.id).gif.source).toBe(
      "Gifbox",
    );
    const played = await get(`/api/messages/${message.id}/gif`, owner.token);
    expect(played.status).toBe(200);
    expect(played.raw.equals(GIF_BYTES)).toBe(true);

    // Deleted, its GIF goes with its words.
    await request(`/api/messages/${message.id}`, peer.token, undefined, "DELETE");
    expect((await get(`/api/messages/${message.id}/gif`, owner.token)).status).toBe(404);
  });

  it("has members' devices search GIPHY with its key, as GIPHY's terms ask", async () => {
    await setUp();
    expect((await settingsFor({ provider: "giphy", key: KEY })).status).toBe(200);
    const snapshot = snapshotOf(await listen(peer.token));
    expect(snapshot.gifs).toEqual({
      provider: "giphy",
      source: "GIPHY",
      loading: "direct",
      rating: "pg",
    });
    expect(JSON.stringify(snapshot)).not.toContain(KEY);
    expect((await get("/api/gifs/key", peer.token)).body).toEqual({ key: KEY });
    // The server does not search GIPHY, or pass its pictures on.
    expect((await get("/api/gifs?q=cat", peer.token)).status).toBe(409);
    const commands = (await get("/api/commands", peer.token)).body.commands as {
      command: string;
    }[];
    expect(commands.map((c) => c.command)).toContain("gif");

    const gif = {
      provider: "giphy" as const,
      id: "abc",
      title: "Cat",
      url: "https://media1.giphy.com/media/abc/200.gif",
      width: 200,
      height: 200,
    };
    const sent = await sendGif(peer.token, gif, "look");
    expect(sent.status).toBe(201);
    expect(sent.body.message.gif.source).toBe("GIPHY");
    expect((await get(`/api/messages/${sent.body.message.id}/gif`, peer.token)).status).toBe(404);
    expect(
      (await sendGif(peer.token, { ...gif, url: "https://media.klipy.example/x.gif" })).status,
    ).toBe(400);
    expect((await sendGif(peer.token, { ...gif, provider: "tenor" as never })).status).toBe(400);
  });

  it("lets pictures load from GIPHY's and KLIPY's servers, and no others", async () => {
    const images = /img-src ([^;]+)/.exec(CONTENT_SECURITY_POLICY)![1]!.split(" ");
    expect(images).toContain(`https://*${GIF_MEDIA_HOSTS.giphy.suffix}`);
    for (const host of GIF_MEDIA_HOSTS.klipy.hosts) expect(images).toContain(`https://${host}`);
    expect(images.filter((source) => source.startsWith("https:"))).toHaveLength(
      1 + GIF_MEDIA_HOSTS.klipy.hosts.length,
    );
  });
});
