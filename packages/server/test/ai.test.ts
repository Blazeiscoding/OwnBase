import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import type { ReadySnapshot, ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import type { Limits } from "../src/limits.js";
import * as harness from "./harness.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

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
    max_tokens?: number;
    max_completion_tokens?: number;
    temperature?: number;
    messages: { role: string; content: string }[];
  };
}

let stub: Server;
let stubBase: string;
let asked: Asked[];
/** What the stub answers next: the model's words, a status to fail with, or as it decides. */
let answer:
  | { words: string }
  | { status: number }
  | { decide: (body: Asked["body"]) => { status: number; json: unknown } };
/** While set, the stub holds every answer until it settles, as a busy model would. */
let hold: Promise<void> | null;
/** Requests the stub is holding now, and the most it has held at once. */
let atOnce: number;
let mostAtOnce: number;

function startStub(): Promise<void> {
  asked = [];
  answer = { words: "Hello team" };
  hold = null;
  atOnce = 0;
  mostAtOnce = 0;
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    const answerIt = () => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      asked.push({
        authorization: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Asked["body"],
      });
      if ("decide" in answer) {
        const { status, json } = answer.decide(asked.at(-1)!.body);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
        return;
      }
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
    };
    req.on("end", () => {
      atOnce++;
      mostAtOnce = Math.max(mostAtOnce, atOnce);
      void Promise.resolve(hold).then(() => {
        atOnce--;
        answerIt();
      });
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

const modelHostOf = (address: string) => new URL(address).host;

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

const listen = (token: string) => harness.connect(base, token, sockets);

const snapshotOf = (frames: ServerToClient[]): ReadySnapshot =>
  frames.find((f) => f.type === "ready") as ReadySnapshot;

/** What the model was given to read, the last time it was asked. */
const lastPrompt = () => asked.at(-1)!.body.messages.at(-1)!.content;

async function setUp(rateLimits: Partial<Limits> | false = false, refusePrivateAddresses = false) {
  ({ server, base } = await startServer({
    dataDir: root,
    rateLimits,
    refusePrivateAddresses,
  }));
  owner = await register("owner", "Olive Owner");
  sam = await register("sam", "Sam Rivera");
  general = server.store.channels.byName("general")!.id;
}

beforeEach(async () => {
  root = tempDir("ai");
  await startStub();
});

afterEach(async () => {
  closeSockets(sockets);
  await server?.stop();
  await new Promise((resolve) => stub.close(resolve));
  removeDir(root);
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

  it("calls no model on this machine or network when the host refuses private addresses", async () => {
    await setUp(false, true);
    const tested = await request("/api/admin/workspace/ai/test", owner.token, {
      address: stubBase,
      model: "tiny",
    });
    expect(tested.status).toBe(200);
    expect(tested.body).toEqual({
      ok: false,
      problem: `The model at ${modelHostOf(stubBase)} is on a private network, and this server only calls models at public addresses.`,
    });
    await turnOn();
    await send(owner.token, general, "The launch moves to Thursday.");
    const asking = await summarise(owner.token, { channelId: general });
    expect(asking.status).toBe(502);
    expect(asking.body.message).toContain("is on a private network");
    expect(asked).toEqual([]);
  });

  it("sends the saved key only to the server it was given for", async () => {
    await setUp();
    await turnOn();
    // A server an admin might point the settings at instead.
    const elsewhere: (string | undefined)[] = [];
    const other = createServer((req, res) => {
      elsewhere.push(req.headers.authorization);
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "hi" } }] }));
      });
    });
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1`;
    try {
      const promoted = await request(
        `/api/admin/users/${sam.id}`,
        owner.token,
        { role: "admin" },
        "PATCH",
      );
      expect(promoted.status).toBe(200);

      // A test elsewhere goes without it; one at the same server goes with it.
      const away = await request("/api/admin/workspace/ai/test", sam.token, {
        address: otherBase,
        model: "tiny",
      });
      expect(away.body.ok).toBe(true);
      expect(elsewhere).toEqual([undefined]);
      const home = await request("/api/admin/workspace/ai/test", sam.token, {
        address: `${stubBase}/`,
        model: "tiny",
      });
      expect(home.body.ok).toBe(true);
      expect(asked.at(-1)!.authorization).toBe(`Bearer ${KEY}`);

      // Moving the settings elsewhere asks for a key, or for none.
      const refused = await request(
        "/api/admin/workspace/ai",
        sam.token,
        {
          enabled: true,
          address: otherBase,
          model: "tiny",
          summaries: true,
          translation: true,
        },
        "PUT",
      );
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe("ai_setup_incomplete");
      const keyless = await request(
        "/api/admin/workspace/ai",
        sam.token,
        {
          enabled: true,
          address: otherBase,
          model: "tiny",
          key: "",
          summaries: true,
          translation: true,
        },
        "PUT",
      );
      expect(keyless.status).toBe(200);
      expect(keyless.body.settings.keySaved).toBe(false);
      await send(sam.token, general, "Lunch at noon?");
      expect((await summarise(sam.token, { channelId: general })).status).toBe(200);
      expect(elsewhere).toEqual([undefined, undefined]);

      // Each test is in the audit history, with where it went but never the key.
      const audit = await get("/api/admin/audit", owner.token);
      const tests = audit.body.entries.filter(
        (e: { action: string }) => e.action === "workspace.ai_tested",
      );
      expect(tests.map((e: { details: unknown }) => e.details)).toEqual([
        { host: modelHostOf(stubBase), model: "tiny", savedKey: true },
        { host: modelHostOf(otherBase), model: "tiny", savedKey: false },
      ]);
      expect(audit.raw).not.toContain(KEY);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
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
});

describe("access after the model answers", () => {
  /** The model's answer, given only after `meanwhile` has run, as if it ran during the wait. */
  const answerAfter = (meanwhile: () => void, words: string) => ({
    decide: () => {
      meanwhile();
      return {
        status: 200,
        json: { choices: [{ index: 0, message: { role: "assistant", content: words } }] },
      };
    },
  });

  const secretRoom = async () => {
    const made = await request("/api/channels", owner.token, {
      type: "private",
      name: "secret-plans",
      memberIds: [sam.id],
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const secret = made.body.channel.id as string;
    return { secret, said: await send(owner.token, secret, "The launch date is a secret") };
  };

  it("refuses a summary to someone removed from the conversation while the model answered", async () => {
    await setUp();
    await turnOn();
    const { secret, said } = await secretRoom();
    const removeSam = () => server.store.channels.removeMember(secret, sam.id);
    answer = answerAfter(removeSam, "- The launch is on 3 March [1]");

    const res = await summarise(sam.token, { channelId: secret });
    expect(asked).toHaveLength(1);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("channel_not_found");
    expect(res.raw).not.toContain("3 March");
    expect(res.raw).not.toContain(said.id);
  });

  it("refuses a translation to someone removed or signed out while the model answered", async () => {
    await setUp();
    await turnOn();
    const { secret, said } = await secretRoom();
    answer = answerAfter(() => server.store.channels.removeMember(secret, sam.id), "Le secret");
    const removed = await request("/api/ai/translate", sam.token, {
      messageId: said.id,
      language: "fr",
    });
    expect(removed.status).toBe(404);
    expect(removed.body.error).toBe("message_not_found");
    expect(removed.raw).not.toContain("Le secret");

    // Signed out everywhere during the wait: the answer is not sent to a session that has ended.
    answer = answerAfter(() => server.store.accounts.deleteSessionsFor(owner.id), "Le secret");
    const signedOut = await request("/api/ai/translate", owner.token, {
      messageId: said.id,
      language: "fr",
    });
    expect(signedOut.status).toBe(401);
    expect(signedOut.raw).not.toContain("Le secret");
    expect(asked).toHaveLength(2);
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
});

describe("what a model's server takes", () => {
  const test = () =>
    request("/api/admin/workspace/ai/test", owner.token, { address: stubBase, model: "tiny" });
  const said = (content: string | null, finish = "stop", thought = 0) => ({
    status: 200,
    json: {
      choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content } }],
      usage: { completion_tokens_details: { reasoning_tokens: thought } },
    },
  });
  const refusal = (status: number, code: string, param: string | null, message: string) => ({
    status,
    json: { error: { message, type: "invalid_request_error", param, code } },
  });
  /** The fields besides the model, the messages and `stream` in each request. */
  const limitsSent = () =>
    asked.map(({ body }) => ({
      max_tokens: body.max_tokens,
      max_completion_tokens: body.max_completion_tokens,
      temperature: body.temperature,
    }));

  it("asks again without the fields a newer model refuses, and leaves it room to think", async () => {
    await setUp();
    await turnOn();
    await send(owner.token, general, "The launch moves to Thursday.");
    // As OpenAI's reference describes its reasoning models; the thinking
    // counts towards the limit.
    answer = {
      decide: (body) => {
        if (body.temperature !== undefined)
          return refusal(
            400,
            "unsupported_value",
            "temperature",
            "Unsupported value: 'temperature' does not support 0.2 with this model.",
          );
        if (body.max_tokens !== undefined)
          return refusal(
            400,
            "unsupported_parameter",
            null,
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          );
        return body.max_completion_tokens! < 5000
          ? said("", "length", body.max_completion_tokens)
          : said("- The launch is on Thursday [1]", "stop", 1200);
      },
    };
    const summary = await summarise(sam.token, { channelId: general });
    expect(summary.status, summary.raw).toBe(200);
    expect(summary.body.text).toBe("- The launch is on Thursday [1]");
    expect(limitsSent()).toEqual([
      { max_tokens: 700, temperature: 0.2 },
      { max_tokens: 700 },
      { max_completion_tokens: 25_700 },
    ]);
  });

  it("gives more room once to a model that thought until its limit, in the field it takes", async () => {
    await setUp();
    // Thinking in the answer, in a field of its own, or counted: each as some servers do.
    for (const cut of [said("<think>Hello, or hi?", "length"), said(null, "length")]) {
      asked = [];
      answer = { decide: (body) => (body.max_tokens! < 5000 ? cut : said("Hello team")) };
      expect((await test()).body).toEqual({ ok: true, reply: "Hello team" });
      expect(limitsSent()).toEqual([
        { max_tokens: 30, temperature: 0.2 },
        { max_tokens: 25_030, temperature: 0.2 },
      ]);
    }

    // No room for more, as a small model's server says: the words it had, or why there are none.
    const small = (first: ReturnType<typeof said>) => ({
      decide: (body: Asked["body"]) =>
        body.max_tokens === 30 ? first : refusal(400, "", "max_tokens", "Longer than the context"),
    });
    answer = small(said("Hello te", "length", 20));
    asked = [];
    expect((await test()).body).toEqual({ ok: true, reply: "Hello te" });
    expect(asked).toHaveLength(2);
    answer = small(said("", "length"));
    expect((await test()).body).toEqual({
      ok: false,
      problem: `The model at ${modelHostOf(stubBase)} used up its limit thinking and wrote no answer. Try again, or choose a model that thinks less.`,
    });
  });

  it("says when the model has gone, and never repeats what its server said", async () => {
    await setUp();
    for (const status of [400, 403, 404]) {
      asked = [];
      answer = {
        decide: () =>
          refusal(status, "model_not_found", null, `The model has been shut down (key ${KEY}).`),
      };
      const gone = await test();
      expect(gone.body).toEqual({
        ok: false,
        problem: `The server at ${modelHostOf(stubBase)} has no model called tiny for this workspace. It may have been retired. An owner or admin can choose another in Workspace settings → AI.`,
      });
      expect(asked).toHaveLength(1);
    }
    // Any other refusal is asked once, and only its number is told.
    asked = [];
    answer = { decide: () => refusal(400, "", "messages", `Too long, max_tokens 30, ${KEY}`) };
    const refused = await test();
    expect(refused.body.problem).toContain("answered with an error (400)");
    expect(refused.raw).not.toContain(KEY);
    expect(asked).toHaveLength(1);
  });
});

describe("requests at once", () => {
  it("sends the model two at a time, lines up the rest, and refuses a second from the same person", async () => {
    await setUp();
    await turnOn();
    const priya = await register("priya", "Priya Shah");
    await request(`/api/channels/${general}/join`, priya.token);
    await send(owner.token, general, "Hello");
    let answerNow!: () => void;
    hold = new Promise((resolve) => (answerNow = resolve));

    const asking = [summarise(sam.token, { channelId: general })];
    await expect.poll(() => atOnce).toBe(1);
    for (const who of [owner, priya]) asking.push(summarise(who.token, { channelId: general }));
    await expect.poll(() => atOnce).toBe(2);
    // Sam's first is still with the model, so a second is refused in words at once.
    const again = await summarise(sam.token, { channelId: general });
    expect(again.status).toBe(429);
    expect(again.body.message).toBe(
      "Your last request to the workspace's AI is still being answered. Try again when it finishes.",
    );

    answerNow();
    expect((await Promise.all(asking)).map((r) => r.status)).toEqual([200, 200, 200]);
    expect(asked).toHaveLength(3);
    expect(mostAtOnce).toBe(2);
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
