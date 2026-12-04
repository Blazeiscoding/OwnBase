import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import {
  AI_SUMMARY_MESSAGES_MAX,
  PROTOCOL_VERSION,
  type ReadySnapshot,
  type ServerToClient,
} from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import type { Limits } from "../src/limits.js";

/**
 * AI with the workspace's own model (K30). No model is reached from tests: a
 * stub that answers as an OpenAI-compatible server does stands in, on this
 * machine, and records what it was sent.
 */
let server: WorkspaceServer;
let base: string;
let root: string;
let owner: { token: string; id: string };
let sam: { token: string; id: string };
let general: string;
const sockets: WebSocket[] = [];

const KEY = "test-secret-" + "a".repeat(8);

interface Asked {
  authorization: string | undefined;
  body: {
    model: string;
    max_tokens: number;
    messages: { role: string; content: string }[];
  };
}

let stub: Server;
let stubBase: string;
let asked: Asked[];
/** What the stub answers next: the model's words, or a status to fail with. */
let answer: { words: string } | { status: number };

function startStub(): Promise<void> {
  asked = [];
  answer = { words: "Hello team" };
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      asked.push({
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Asked["body"],
      });
      if ("status" in answer) {
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "no" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: answer.words } }],
        }),
      );
    });
  });
  return new Promise((resolve) =>
    stub.listen(0, "127.0.0.1", () => {
      stubBase = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`;
      resolve();
    }),
  );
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
  const raw = await response.text();
  let parsed: any = raw;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // not JSON
  }
  return { status: response.status, raw, body: parsed };
}

const get = (path: string, auth: string) => request(path, auth, undefined, "GET");

const register = async (handle: string, displayName = handle) => {
  const res = await request("/api/auth/register", null, {
    handle,
    displayName,
    password: "password123",
  });
  return { token: res.body.token as string, id: res.body.user.id as string };
};

const turnOn = async (extra: Record<string, unknown> = {}) => {
  const res = await request(
    "/api/admin/workspace/ai",
    owner.token,
    {
      enabled: true,
      address: stubBase,
      model: "tiny",
      key: KEY,
      summaries: true,
      translation: true,
      ...extra,
    },
    "PUT",
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res;
};

const send = async (auth: string, channelId: string, text: string, extra = {}) => {
  const res = await request(`/api/channels/${channelId}/messages`, auth, { text, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.message as { id: string; seq: number };
};

const summarise = (auth: string, body: Record<string, unknown>) =>
  request("/api/ai/summary", auth, { language: "en", ...body });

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

/** What the model was given to read, the last time it was asked. */
const lastPrompt = () => asked.at(-1)!.body.messages.at(-1)!.content;

async function setUp(rateLimits: Partial<Limits> | false = false) {
  server = await createWorkspaceServer({
    dataDir: root,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits,
  });
  base = `http://127.0.0.1:${server.port}`;
  owner = await register("owner", "Olive Owner");
  sam = await register("sam", "Sam Rivera");
  general = server.store.channels.byName("general")!.id;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ownbase-ai-"));
  await startStub();
});

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.stop();
  await new Promise((resolve) => stub.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

describe("AI settings", () => {
  it("is off until an owner or admin turns it on, and asks for an address and a model", async () => {
    await setUp();
    expect(snapshotOf(await listen(sam.token)).ai).toBeNull();
    const off = await summarise(sam.token, { channelId: general });
    expect(off.status).toBe(404);
    expect(off.body.error).toBe("ai_off");

    const asMember = await request(
      "/api/admin/workspace/ai",
      sam.token,
      { enabled: true, address: stubBase, model: "tiny", summaries: true, translation: true },
      "PUT",
    );
    expect(asMember.status).toBe(403);
    const noAddress = await request(
      "/api/admin/workspace/ai",
      owner.token,
      { enabled: true, model: "tiny", summaries: true, translation: true },
      "PUT",
    );
    expect(noAddress.status).toBe(400);
    expect(noAddress.body.message).toMatch(/address/);
    const badAddress = await request(
      "/api/admin/workspace/ai",
      owner.token,
      { enabled: true, address: "ftp://x", model: "tiny", summaries: true, translation: true },
      "PUT",
    );
    expect(badAddress.status).toBe(400);
    expect(asked).toHaveLength(0);
  });

  it("keeps the key on the server: no client response, event or audit entry carries it", async () => {
    await setUp();
    const frames = await listen(sam.token);
    const saved = await turnOn();
    expect(saved.body.settings).toEqual({
      enabled: true,
      address: stubBase,
      model: "tiny",
      keySaved: true,
      summaries: true,
      translation: true,
      transcriptionAddress: null,
      transcriptionModel: "",
    });
    expect(saved.raw).not.toContain(KEY);
    expect((await get("/api/admin/workspace/ai", owner.token)).raw).not.toContain(KEY);

    // Members hear which features are on, and nothing else.
    await expect
      .poll(() => frames.find((f) => f.type === "ephemeral" && f.event.type === "workspace.ai"))
      .toMatchObject({ event: { ai: { summaries: true, translation: true, notes: false } } });
    const later = await listen(sam.token);
    expect(snapshotOf(later).ai).toEqual({ summaries: true, translation: true, notes: false });
    for (const said of [frames, later]) {
      expect(JSON.stringify(said)).not.toContain(KEY);
      expect(JSON.stringify(said)).not.toContain(stubBase);
    }

    const audit = await get("/api/admin/audit", owner.token);
    const entry = audit.body.entries.find(
      (e: { action: string }) => e.action === "workspace.ai_changed",
    );
    expect(entry.details).toMatchObject({ enabled: true, model: "tiny", keyChanged: true });
    expect(audit.raw).not.toContain(KEY);

    // The model is sent the key, and so are only the people who asked of it.
    await send(sam.token, general, "Lunch at noon?");
    const summary = await summarise(sam.token, { channelId: general });
    expect(summary.status).toBe(200);
    expect(summary.raw).not.toContain(KEY);
    expect(asked.at(-1)!.authorization).toBe(`Bearer ${KEY}`);

    // Saved again without a key, it keeps the one it has; an empty one removes it.
    expect((await turnOn({ key: undefined })).body.settings.keySaved).toBe(true);
    expect((await turnOn({ key: "" })).body.settings.keySaved).toBe(false);
  });

  it("tests the settings with one small request and says what came back", async () => {
    await setUp();
    answer = { words: "Hello, team!" };
    const ok = await request("/api/admin/workspace/ai/test", owner.token, {
      address: stubBase,
      model: "tiny",
    });
    expect(ok.body).toEqual({ ok: true, reply: "Hello, team!" });
    expect(asked[0]!.body.max_tokens).toBeLessThanOrEqual(30);

    answer = { status: 401 };
    const refused = await request("/api/admin/workspace/ai/test", owner.token, {
      address: stubBase,
      model: "tiny",
      key: "wrong",
    });
    expect(refused.body).toEqual({
      ok: false,
      problem: `The model's server at ${new URL(stubBase).host} refused the key. Check the key.`,
    });

    answer = { status: 404 };
    const missing = await request("/api/admin/workspace/ai/test", owner.token, {
      address: stubBase,
      model: "huge",
    });
    expect(missing.body.problem).toMatch(/no model called huge/);
  });
});

describe("summaries", () => {
  it("summarise a thread, citing numbered messages, and drop numbers the model made up", async () => {
    await setUp();
    await turnOn();
    const rootMsg = await send(owner.token, general, "Should we ship on Friday?");
    const yes = await send(sam.token, general, "Yes, <@" + owner.id + "> the tests pass.", {
      threadRootId: rootMsg.id,
    });
    await send(owner.token, general, "Unrelated chatter");
    answer = { words: "- Ship on Friday [2], as asked [1]. Also [7]." };

    const res = await summarise(sam.token, { channelId: general, threadRootId: rootMsg.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.text).toBe("- Ship on Friday [2], as asked [1]. Also [7].");
    expect(res.body.sources).toEqual([
      { n: 1, messageId: rootMsg.id, channelId: general, threadRootId: null },
      { n: 2, messageId: yes.id, channelId: general, threadRootId: rootMsg.id },
    ]);
    expect(res.body).toMatchObject({ messages: 2, people: 2, cut: false });

    // Names, not ids; the thread alone, oldest first.
    expect(lastPrompt()).toBe(
      "Thread in #general, oldest first:\n\n" +
        "[1] Olive Owner: Should we ship on Friday?\n" +
        "[2] Sam Rivera: Yes, @Olive Owner the tests pass.",
    );
    expect(asked.at(-1)!.body.messages[0]!.content).toContain("Write in English.");
  });

  it("covers exactly the messages others wrote after the reader's read mark", async () => {
    await setUp();
    await turnOn();
    const read = await send(owner.token, general, "Old news");
    await send(sam.token, general, "My own reply");
    await send(owner.token, general, "Fresh one");
    await send(owner.token, general, "And another");

    const res = await summarise(sam.token, { channelId: general, afterSeq: read.seq });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ messages: 2, people: 1 });
    expect(lastPrompt()).toContain("[1] Olive Owner: Fresh one\n[2] Olive Owner: And another");
    expect(lastPrompt()).not.toContain("Old news");
    expect(lastPrompt()).not.toContain("My own reply");
  });

  it("summarises recent messages, leaving out deleted ones and those of someone blocked", async () => {
    await setUp();
    await turnOn();
    const priya = await register("priya", "Priya Shah");
    await request(`/api/channels/${general}/join`, priya.token);
    await send(owner.token, general, "Kept words");
    const gone = await send(owner.token, general, "Deleted words");
    expect(
      (await request(`/api/messages/${gone.id}`, owner.token, undefined, "DELETE")).status,
    ).toBe(200);
    await send(priya.token, general, "Words from someone blocked");
    expect((await request(`/api/me/blocks/${priya.id}`, sam.token, undefined, "PUT")).status).toBe(
      200,
    );

    const res = await summarise(sam.token, { channelId: general });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(lastPrompt()).toContain("Kept words");
    expect(lastPrompt()).not.toContain("Deleted words");
    expect(lastPrompt()).not.toContain("Words from someone blocked");
    // A deleted message's words are already gone; it is not counted, or sent as an empty line, either.
    expect(res.body).toMatchObject({ messages: 1, people: 1 });
  });

  it("refuses a conversation the asker can no longer read, and sends the model nothing of it", async () => {
    await setUp();
    await turnOn();
    const made = await request("/api/channels", owner.token, {
      type: "private",
      name: "secret-plans",
      memberIds: [sam.id],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const secret = made.body.channel.id as string;
    await send(owner.token, secret, "The launch date is a secret");
    expect((await summarise(sam.token, { channelId: secret })).status).toBe(200);
    const before = asked.length;

    expect((await request(`/api/channels/${secret}/leave`, sam.token)).status).toBe(200);
    const after = await summarise(sam.token, { channelId: secret });
    expect(after.status).toBe(404);
    // A thread in it is refused as well.
    const root2 = server.store.messages.forSummary({
      channelId: secret,
      readerId: owner.id,
      limit: 1,
    })[0]!;
    expect((await summarise(sam.token, { channelId: secret, threadRootId: root2.id })).status).toBe(
      404,
    );
    expect(asked).toHaveLength(before);
  });

  it("sends at most 300 messages, the newest, and says older ones were left out", async () => {
    await setUp();
    await turnOn();
    const first = await send(owner.token, general, "message 0");
    for (let i = 1; i < AI_SUMMARY_MESSAGES_MAX + 10; i++)
      await send(owner.token, general, `message ${i}`);
    const res = await summarise(sam.token, { channelId: general, afterSeq: first.seq - 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ messages: AI_SUMMARY_MESSAGES_MAX, cut: true });
    const prompt = lastPrompt();
    expect(prompt).toContain(`message ${AI_SUMMARY_MESSAGES_MAX + 9}`);
    expect(prompt).not.toContain("message 9\n");
    expect(prompt.split("\n").filter((line) => line.startsWith("["))).toHaveLength(
      AI_SUMMARY_MESSAGES_MAX,
    );
  }, 60_000);

  it("keeps a summary to about 24,000 characters, newest first", async () => {
    await setUp();
    await turnOn();
    const long = "word ".repeat(1500);
    const first = await send(owner.token, general, `first ${long}`);
    for (let i = 0; i < 6; i++) await send(owner.token, general, `${i} ${long}`);
    const res = await summarise(sam.token, { channelId: general, afterSeq: first.seq - 1 });
    expect(res.body.cut).toBe(true);
    expect(lastPrompt().length).toBeLessThanOrEqual(24_000 + 200);
    expect(lastPrompt()).toContain("5 word");
    expect(lastPrompt()).not.toContain("first word");
  });

  it("says plainly when the model cannot be reached", async () => {
    await setUp();
    await turnOn({ address: "http://127.0.0.1:1/v1" });
    await send(owner.token, general, "Hello");
    const res = await summarise(sam.token, { channelId: general });
    expect(res.status).toBe(502);
    expect(res.body.message).toBe(
      "The model at 127.0.0.1:1 could not be reached. Check the address, and that the model's server is running.",
    );
  });
});

describe("translation", () => {
  it("translates one message the reader can read, into their language, with its marks", async () => {
    await setUp();
    await turnOn();
    const hindi = await send(owner.token, general, "नमस्ते <@" + sam.id + ">");
    answer = { words: "Hello <@" + sam.id + ">" };
    const res = await request("/api/ai/translate", sam.token, {
      messageId: hindi.id,
      language: "en-GB",
    });
    expect(res.body).toEqual({
      messageId: hindi.id,
      language: "en-GB",
      text: "Hello <@" + sam.id + ">",
    });
    expect(asked.at(-1)!.body.messages[0]!.content).toContain("into British English");
    expect(lastPrompt()).toBe("नमस्ते <@" + sam.id + ">");
  });

  it("is refused while translation is off, and for a message the reader cannot read", async () => {
    await setUp();
    await turnOn({ translation: false });
    expect(snapshotOf(await listen(sam.token)).ai).toEqual({
      summaries: true,
      translation: false,
      notes: false,
    });
    const msg = await send(owner.token, general, "Hola");
    const off = await request("/api/ai/translate", sam.token, {
      messageId: msg.id,
      language: "en",
    });
    expect(off.status).toBe(404);
    expect(off.body.message).toBe("Translation is turned off in this workspace.");

    await turnOn();
    const made = await request("/api/channels", owner.token, { type: "private", name: "own" });
    const hidden = await send(owner.token, made.body.channel.id, "Secreto");
    const refused = await request("/api/ai/translate", sam.token, {
      messageId: hidden.id,
      language: "en",
    });
    expect(refused.status).toBe(404);
    expect(asked).toHaveLength(0);
  });
});

describe("rate limit", () => {
  it("refuses a person who asks too much, in plain words, and not someone else", async () => {
    await setUp({ ai: { burst: 2, perMinute: 0.01 } });
    await turnOn();
    await send(owner.token, general, "Hello");
    expect((await summarise(sam.token, { channelId: general })).status).toBe(200);
    expect((await summarise(sam.token, { channelId: general })).status).toBe(200);
    const third = await summarise(sam.token, { channelId: general });
    expect(third.status).toBe(429);
    expect(third.body.message).toMatch(
      /^You have asked the workspace's AI for a lot in the last few minutes\. Try again in \d+ minutes\.$/,
    );
    expect((await summarise(owner.token, { channelId: general })).status).toBe(200);
  });
});
