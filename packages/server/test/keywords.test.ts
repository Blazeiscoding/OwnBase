import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Keyword alerts (K11): each account's list, kept and told to its own
 * devices, and Activity's Mentions finding messages that hold one.
 */
let server: WorkspaceServer | undefined;
let dataDir: string;
let base: string;
let owner: { token: string; id: string };
let peer: { token: string; id: string };
let general: string;
const sockets: WebSocket[] = [];

async function request(path: string, body?: unknown, method = "POST", auth = owner.token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function register(handle: string) {
  const made = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  const body = (await made.json()) as any;
  return { token: body.token as string, id: body.user.id as string };
}

async function connect(auth: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(
      JSON.stringify({
        type: "hello",
        token: auth,
        lastSeq: null,
        protocolVersion: PROTOCOL_VERSION,
      }),
    ),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return frames;
}
const ready = (frames: ServerToClient[]) => frames.find((f) => f.type === "ready") as any;

const setKeywords = (keywords: string[], auth = owner.token) =>
  request("/api/me/keywords", { keywords }, "PUT", auth);
const post = async (channelId: string, text: string, auth = peer.token, extra = {}) => {
  const sent = await request(
    `/api/channels/${channelId}/messages`,
    { text, nonce: `${Math.random()}`, ...extra },
    "POST",
    auth,
  );
  expect(sent.status, JSON.stringify(sent.body)).toBe(201);
  return sent.body.message as { id: string; text: string };
};
const mentions = async (auth = owner.token, cursor?: string, limit = 30) =>
  (
    await request(
      `/api/activity?mode=mentions&limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`,
      undefined,
      "GET",
      auth,
    )
  ).body as { messages: { id: string; text: string }[]; nextCursor: string | null };
const texts = async (auth = owner.token) => (await mentions(auth)).messages.map((m) => m.text);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-keywords-"));
  server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  owner = await register("owner");
  peer = await register("peer");
  general = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.stop();
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("an account's keywords", () => {
  it("start empty, and are kept in the order given, tidied, without repeats", async () => {
    expect(ready(await connect(owner.token)).keywords).toEqual([]);
    const saved = await setKeywords(["  release  notes ", "Launch", "launch", "RELEASE NOTES", ""]);
    expect(saved).toEqual({ status: 200, body: { keywords: ["release notes", "Launch"] } });
    expect((await request("/api/me/keywords", undefined, "GET")).body).toEqual({
      keywords: ["release notes", "Launch"],
    });
    expect(ready(await connect(owner.token)).keywords).toEqual(["release notes", "Launch"]);
    // Someone else's are their own.
    expect(ready(await connect(peer.token)).keywords).toEqual([]);
  });
});

describe("Activity's Mentions", () => {
  it("lists messages with a keyword sent since it was added, beside mentions", async () => {
    await post(general, "the release went out before you asked");
    await tick();
    await setKeywords(["release"]);
    await tick();
    await post(general, `<@${owner.id}> have a look`);
    await post(general, "The Release is out");
    await post(general, "released, and nothing else");
    await post(general, "release from me", owner.token);
    expect(await texts()).toEqual(["The Release is out", `<@${owner.id}> have a look`]);
    // Nobody else's keywords, nobody else's list.
    expect(await texts(peer.token)).toEqual([]);
  });

  it("leaves out a muted conversation, a muted thread and a blocked sender", async () => {
    await setKeywords(["release"]);
    await tick();
    const root = await post(general, "thread about the release");
    await request(`/api/messages/${root.id}/mute`, { muted: true }, "PUT");
    await post(general, "release in the thread", peer.token, { threadRootId: root.id });
    const random = (
      await request("/api/channels", { name: "random", type: "public" }, "POST", peer.token)
    ).body.channel.id as string;
    await request(`/api/channels/${random}/join`, {}, "POST");
    await request(`/api/channels/${random}/prefs`, { muted: true }, "PATCH");
    await post(random, "release in a muted channel");
    expect(await texts()).toEqual(["thread about the release"]);
    await request(`/api/me/blocks/${peer.id}`, undefined, "PUT");
    expect(await texts()).toEqual([]);
  });
});
