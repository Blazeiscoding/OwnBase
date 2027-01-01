import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Message, ReadySnapshot, ServerToClient, WorkspaceEvent } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { appDelivery } from "../src/events/registry.js";
import type { FetchedPreview } from "../src/linkPreview.js";
import * as harness from "./harness.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/** An event's Slack Events API shape, or null when no app is told of it. */
const toSlackEvent = (event: WorkspaceEvent) => appDelivery(event)?.slack(event) ?? null;

/**
 * Link previews on the server (E2): found after a message is committed and
 * told as a `message.updated` that says `previewsOnly`, kept with the message
 * through edits, removed by its sender for good, gone with it, served with
 * their picture only to its readers, and turned off by an owner or admin.
 * The pages are not on the network here: the server is given what each
 * address would show (`fetchLinkPreview`); linkPreview.test.ts covers the
 * real fetch and its guard.
 */
let server: WorkspaceServer;
let base: string;
let root: string;
let owner: { token: string; id: string };
let peer: { token: string; id: string };
let outsider: { token: string; id: string };
let general: string;
let fetched: string[];
const sockets: WebSocket[] = [];

const PICTURE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR", "ascii"),
  Buffer.from([0, 0, 4, 0xb0, 0, 0, 2, 0x76]),
  Buffer.alloc(40, 7),
]);

/** What each address shows; anything else has nothing to preview. */
const PAGES: Record<string, Omit<FetchedPreview, "url">> = {
  "https://news.example/launch": {
    title: "Launch day",
    description: "Everything ships at noon.",
    siteName: "Example News",
    image: { bytes: PICTURE, type: "image/png", width: 1200, height: 630 },
  },
  "https://docs.example/plan": {
    title: "The plan",
    description: "",
    siteName: "Docs",
    image: null,
  },
  // Another page of the same site, showing the same picture.
  "https://news.example/later": {
    title: "Later that day",
    description: "It shipped.",
    siteName: "Example News",
    image: { bytes: Buffer.from(PICTURE), type: "image/png", width: 1200, height: 630 },
  },
  "https://blog.example/post": {
    title: "A post",
    description: "Words about things.",
    siteName: "Blog",
    image: null,
  },
};

async function start(extra: Record<string, unknown> = {}) {
  ({ server, base } = await startServer({
    dataDir: root,
    fetchLinkPreview: async (url: string) => {
      fetched.push(url);
      const shown = PAGES[url];
      return shown ? { url, ...shown } : null;
    },
    ...extra,
  }));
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
  return {
    status: response.status,
    type,
    body: type.startsWith("application/json")
      ? ((await response.json()) as any)
      : Buffer.from(await response.arrayBuffer()),
  };
}

const post = async (auth: string, channel: string, text: string): Promise<Message> => {
  const res = await request(`/api/channels/${channel}/messages`, auth, { text });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.message;
};

const register = (handle: string) => harness.register(base, handle);

/** One message as a reader of its conversation gets it now. */
const read = async (auth: string, channelId: string, id: string): Promise<Message> =>
  (await request(`/api/channels/${channelId}/messages`, auth, undefined, "GET")).body.messages.find(
    (m: Message) => m.id === id,
  );

/** Waits for a message's previews to be the ones named, by url. */
const previewsOf = async (channelId: string, id: string, urls: string[]) => {
  await expect
    .poll(async () => (await read(owner.token, channelId, id)).previews.map((p) => p.url))
    .toEqual(urls);
  return (await read(owner.token, channelId, id)).previews;
};

/** Everything the event log holds, as the raw text it is stored as. */
const logged = () => JSON.stringify(server.store.eventsSince(0, owner.id, 100_000) ?? []);

const listen = (token: string) => harness.connect(base, token, sockets);

beforeEach(async () => {
  root = tempDir("previews");
  fetched = [];
  await start();
  owner = await register("owner");
  peer = await register("peer");
  outsider = await register("outsider");
  general = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  closeSockets(sockets);
  await server.stop();
  removeDir(root);
});

describe("link previews", () => {
  it("come a moment after the message, in the order of its links, as no edit to apps", async () => {
    const frames = await listen(owner.token);
    const message = await post(
      peer.token,
      general,
      "Read https://news.example/launch and https://nothing.example/ then <https://docs.example/plan|the plan>",
    );
    expect(message.previews).toEqual([]);
    const previews = await previewsOf(general, message.id, [
      "https://news.example/launch",
      "https://docs.example/plan",
    ]);
    expect(previews[0]).toMatchObject({
      title: "Launch day",
      description: "Everything ships at noon.",
      siteName: "Example News",
      image: { width: 1200, height: 630 },
    });
    expect(previews[1]!.image).toBeNull();
    expect(fetched.sort()).toEqual([
      "https://docs.example/plan",
      "https://news.example/launch",
      "https://nothing.example/",
    ]);

    // Told as a change to its previews only, which apps are not sent.
    const heard = frames.flatMap((f) =>
      f.type === "event" && f.envelope.event.type === "message.updated" ? [f.envelope.event] : [],
    );
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ previewsOnly: true, message: { id: message.id } });
    expect(toSlackEvent(heard[0]!)).toBeNull();
    expect(
      toSlackEvent({ type: "message.updated", message: { ...message, text: "edited" } }),
    ).toMatchObject({ subtype: "message_changed" });
    expect(ready(frames).linkPreviews).toBe(true);
  });

  it("serve their picture to readers of the message, and to nobody else", async () => {
    const secret = (
      await request("/api/channels", owner.token, {
        type: "private",
        name: "secret",
        memberIds: [peer.id],
      })
    ).body.channel.id as string;
    const message = await post(peer.token, secret, "https://news.example/launch");
    const [preview] = await previewsOf(secret, message.id, ["https://news.example/launch"]);
    const image = await request(
      `/api/link-previews/${preview!.id}/image`,
      peer.token,
      undefined,
      "GET",
    );
    expect(image.status).toBe(200);
    expect(image.type).toBe("image/png");
    expect(Buffer.compare(image.body as Buffer, PICTURE)).toBe(0);
    for (const [who, status] of [
      [outsider.token, 404],
      [null, 401],
    ] as const) {
      expect(
        (await request(`/api/link-previews/${preview!.id}/image`, who, undefined, "GET")).status,
      ).toBe(status);
    }
    // One with no picture has none to serve.
    const plain = await post(peer.token, secret, "https://docs.example/plan");
    const [noImage] = await previewsOf(secret, plain.id, ["https://docs.example/plan"]);
    expect(
      (await request(`/api/link-previews/${noImage!.id}/image`, peer.token, undefined, "GET"))
        .status,
    ).toBe(404);
  });

  it.each([
    ["past the storage limit", { maxStorageBytes: PICTURE.length - 1 }],
    ["on a nearly full disk", { minFreeDiskBytes: 2 ** 52 }],
  ])("keep their words and leave out their picture %s", async (_, limits) => {
    await server.stop();
    await start(limits);
    const message = await post(peer.token, general, "https://news.example/launch");
    const [preview] = await previewsOf(general, message.id, ["https://news.example/launch"]);
    expect(preview).toMatchObject({
      title: "Launch day",
      description: "Everything ships at noon.",
      siteName: "Example News",
      image: null,
    });
  });

  it("go with a deleted message, out of the log too", async () => {
    const message = await post(peer.token, general, "https://news.example/launch");
    const [preview] = await previewsOf(general, message.id, ["https://news.example/launch"]);
    expect(logged()).toContain("Launch day");
    await request(`/api/messages/${message.id}`, peer.token, undefined, "DELETE");
    expect(server.store.messages.previewRows(message.id)).toEqual([]);
    expect(logged()).not.toContain("Launch day");
    expect(
      (await request(`/api/link-previews/${preview!.id}/image`, peer.token, undefined, "GET"))
        .status,
    ).toBe(404);
  });

  /** The pictures kept for previews, however many previews show them, and their bytes. */
  const keptPictures = () =>
    server.store.db
      .prepare(
        "SELECT COUNT(*) AS count, COALESCE(SUM(length(image)), 0) AS bytes FROM link_preview_images",
      )
      .get() as { count: number; bytes: number };
  const pictureOf = async (id: string) => {
    const got = await request(`/api/link-previews/${id}/image`, owner.token, undefined, "GET");
    return got.status === 200 ? (got.body as Buffer) : got.status;
  };

  it("keep a picture once however many messages show it", async () => {
    const previews = [];
    for (let i = 0; i < 10; i++) {
      const message = await post(peer.token, general, `look https://news.example/launch ${i}`);
      previews.push(...(await previewsOf(general, message.id, ["https://news.example/launch"])));
    }
    // Another page of the site with the same picture shares it too.
    const later = await post(peer.token, general, "https://news.example/later");
    previews.push(...(await previewsOf(general, later.id, ["https://news.example/later"])));
    expect(keptPictures()).toEqual({ count: 1, bytes: PICTURE.length });
    for (const preview of previews) {
      expect(preview.image).toEqual({ width: 1200, height: 630 });
      expect(await pictureOf(preview.id)).toEqual(PICTURE);
    }
  });

  it("keep a shared picture until the last preview showing it goes", async () => {
    const first = await post(peer.token, general, "https://news.example/launch");
    const second = await post(peer.token, general, "https://news.example/launch again");
    const third = await post(peer.token, general, "https://news.example/later");
    const [a] = await previewsOf(general, first.id, ["https://news.example/launch"]);
    const [b] = await previewsOf(general, second.id, ["https://news.example/launch"]);
    const [c] = await previewsOf(general, third.id, ["https://news.example/later"]);
    expect(keptPictures().count).toBe(1);

    // Its message deleted.
    await request(`/api/messages/${first.id}`, peer.token, undefined, "DELETE");
    expect(await pictureOf(a!.id)).toBe(404);
    expect(await pictureOf(b!.id)).toEqual(PICTURE);
    // Taken off by its sender.
    expect(
      (await request(`/api/link-previews/${b!.id}`, peer.token, undefined, "DELETE")).status,
    ).toBe(200);
    expect(await pictureOf(c!.id)).toEqual(PICTURE);
    expect(keptPictures().count).toBe(1);
    // Edited away, the last one: the picture goes with it.
    const edited = await request(
      `/api/messages/${third.id}`,
      peer.token,
      { text: "no link any more", expectedText: "https://news.example/later" },
      "PATCH",
    );
    expect(edited.status).toBe(200);
    expect(server.store.messages.previewRows(third.id)).toEqual([]);
    expect(keptPictures()).toEqual({ count: 0, bytes: 0 });
  });

  it("let a picture go when retention takes the last message showing it", async () => {
    const message = await post(peer.token, general, "https://news.example/launch");
    await previewsOf(general, message.id, ["https://news.example/launch"]);
    expect(keptPictures().count).toBe(1);
    // The rows go by the cascade from their message, not one by one.
    server.store.transaction(() => server.store.messages.purgeBefore(Date.now() + 1000));
    expect(server.store.messages.get(message.id)).toBeNull();
    expect(keptPictures()).toEqual({ count: 0, bytes: 0 });
  });

  it("show a kept picture again on a full workspace, since it takes no more room", async () => {
    const message = await post(peer.token, general, "https://news.example/launch");
    await previewsOf(general, message.id, ["https://news.example/launch"]);
    await server.stop();
    await start({ maxStorageBytes: PICTURE.length - 1 });
    const later = await post(peer.token, general, "https://news.example/later");
    const [preview] = await previewsOf(general, later.id, ["https://news.example/later"]);
    expect(preview!.image).toEqual({ width: 1200, height: 630 });
    expect(keptPictures().count).toBe(1);
  });

  it("wait their turn, so one sender's slow links leave room for everyone else's", async () => {
    // Pages under slow.example answer only once let go, as a slow site would.
    const waiting: (() => void)[] = [];
    let slow = true;
    await server.stop();
    await start({
      fetchLinkPreview: async (url: string) => {
        fetched.push(url);
        if (url.startsWith("https://slow.example/") && slow)
          await new Promise<void>((resolve) => waiting.push(resolve));
        const shown = PAGES[url];
        return shown ? { url, ...shown } : null;
      },
    });
    // Two are fetched at once, five more of one sender's wait, and the rest go without.
    for (let i = 1; i <= 10; i++) await post(owner.token, general, `https://slow.example/${i}`);
    await expect.poll(() => fetched.length).toBe(2);
    const theirs = await post(peer.token, general, "https://news.example/launch");

    slow = false;
    for (const resolve of waiting.splice(0)) resolve();
    await previewsOf(general, theirs.id, ["https://news.example/launch"]);
    // The peer's link was taken after at most one more of the owner's.
    expect(fetched.indexOf("https://news.example/launch")).toBeLessThanOrEqual(3);
    await expect.poll(() => fetched.length).toBe(8);
    await new Promise((resolve) => setImmediate(resolve));
    expect(fetched.filter((url) => url.startsWith("https://slow.example/")).sort()).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((i) => `https://slow.example/${i}`).sort(),
    );
  });
});

const ready = (frames: ServerToClient[]) =>
  frames.find((f): f is ReadySnapshot => f.type === "ready")!;
