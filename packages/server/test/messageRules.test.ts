import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APP_SCOPES, DEFAULT_MESSAGE_RULES, type MessageRules } from "@ownbase/protocol";
import { listedWordIn } from "../src/messages/contentRules.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Message rules (K25): words the workspace does not allow, links only from
 * members, and a limit on mentions. Each is the server's, on every post and
 * edit, refused with a code and words and counted in the audit history
 * without the words; a flagged word posts and lands in Reported messages.
 */
let server: WorkspaceServer;
let base: string;
type Account = { token: string; id: string };
let maya: Account;
let sam: Account;
let priya: Account;

async function call<T = any>(path: string, token: string | null, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (text.startsWith("{") ? JSON.parse(text) : text) as T };
}

async function register(handle: string): Promise<Account> {
  const made = await call<{ token: string; user: { id: string } }>(
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle, password: "password123" },
  );
  return { token: made.data.token, id: made.data.user.id };
}

const setRules = (token: string, rules: Partial<MessageRules>) =>
  call<{ rules: MessageRules }>("/api/admin/workspace/message-rules", token, "PUT", {
    ...DEFAULT_MESSAGE_RULES,
    ...rules,
  });
const post = (token: string, channelId: string, body: Record<string, unknown>) =>
  call(`/api/channels/${channelId}/messages`, token, "POST", body);
const edit = (token: string, id: string, text: string, expectedText: string) =>
  call(`/api/messages/${id}`, token, "PATCH", { text, expectedText });
const general = () => server.store.channels.byName("general")!.id;
const texts = (channelId: string) =>
  server.store.messages.list({ channelId, limit: 50 }).map((m) => m.text);
const blocks = () =>
  server.store.audit
    .list({ limit: 50 })
    .filter((e) => e.action === "message.blocked_by_rule")
    .map((e) => [e.actorId, e.details]);

const WORD_REFUSAL = {
  error: "word_not_allowed",
  message: "Your message has a word this workspace does not allow.",
};

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    accessPolicy: "account_required",
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  maya = await register("maya");
  sam = await register("sam");
  priya = await register("priya");
  expect(
    (await call(`/api/admin/users/${priya.id}`, maya.token, "PATCH", { role: "admin" })).status,
  ).toBe(200);
});

afterEach(async () => {
  await server.stop();
});

describe("listed words", () => {
  it("match as whole words and phrases, whatever their case or spacing", () => {
    const words = ["darn", "free money", "c++"];
    expect(listedWordIn(words, "Well DARN it")).toBe("darn");
    expect(listedWordIn(words, "darn.")).toBe("darn");
    expect(listedWordIn(words, "darning socks")).toBeNull();
    expect(listedWordIn(words, "undarn")).toBeNull();
    expect(listedWordIn(words, "get FREE   money now")).toBe("free money");
    expect(listedWordIn(words, "freemoney")).toBeNull();
    expect(listedWordIn(words, "I like c++ a lot")).toBe("c++");
    expect(listedWordIn(["ärger"], "So ein ÄRGER!")).toBe("ärger");
    expect(listedWordIn(["ärger"], "verärgert")).toBeNull();
    expect(listedWordIn([], "anything")).toBeNull();
  });
});

describe("the message rules", () => {
  it("start empty, are the owner's and admins' to change, and say what changed without the words", async () => {
    expect((await call("/api/admin/workspace/message-rules", maya.token)).data).toEqual({
      rules: DEFAULT_MESSAGE_RULES,
    });
    expect((await call("/api/admin/workspace/message-rules", sam.token)).status).toBe(403);
    expect((await setRules(sam.token, { words: ["darn"] })).status).toBe(403);

    const set = await setRules(priya.token, {
      words: ["  darn ", "Darn", "", "free   money"],
      maxMentions: 3,
    });
    expect(set.data.rules).toEqual({
      ...DEFAULT_MESSAGE_RULES,
      words: ["darn", "free money"],
      maxMentions: 3,
    });
    expect((await call("/api/admin/workspace/message-rules", maya.token)).data.rules).toEqual(
      set.data.rules,
    );
    await setRules(maya.token, { words: ["darn", "heck"], maxMentions: 3, wordAction: "flag" });
    const audit = server.store.audit
      .list({ limit: 10 })
      .filter((e) => e.action === "workspace.message_rules_changed")
      .map((e) => [e.actorId, e.details]);
    expect(audit).toEqual([
      [maya.id, { wordsAdded: 1, wordsRemoved: 1, wordAction: "flag" }],
      [priya.id, { wordsAdded: 2, maxMentions: 3 }],
    ]);
    expect(JSON.stringify(audit)).not.toContain("darn");
    // The same rules again change nothing.
    await setRules(maya.token, { words: ["darn", "heck"], maxMentions: 3, wordAction: "flag" });
    expect(
      server.store.audit
        .list({ limit: 10 })
        .filter((e) => e.action === "workspace.message_rules_changed"),
    ).toHaveLength(2);
  });
});

describe("a blocked word", () => {
  it("refuses a message, a reply and a scheduled one, and counts each without its words", async () => {
    await setRules(maya.token, { words: ["darn"] });
    const channelId = general();
    expect(await post(sam.token, channelId, { text: "Well, darn." })).toEqual({
      status: 403,
      data: expect.objectContaining(WORD_REFUSAL),
    });
    const root = await post(maya.token, channelId, { text: "Plans?" });
    const reply = await post(sam.token, channelId, {
      text: "DARN",
      threadRootId: root.data.message.id,
    });
    expect(reply.data.error).toBe("word_not_allowed");
    const later = await call(`/api/channels/${channelId}/scheduled`, sam.token, "POST", {
      text: "darn it",
      sendAt: Date.now() + 60_000,
    });
    expect(later.data.error).toBe("word_not_allowed");
    // A poll's choices are its words too.
    const poll = await post(sam.token, channelId, {
      text: "Lunch?",
      poll: { options: ["Pizza", "darn salad"], multiple: false, anonymous: false },
    });
    expect(poll.data.error).toBe("word_not_allowed");
    expect(texts(channelId)).toEqual(["Plans?"]);
    expect(blocks()).toEqual([
      [sam.id, { rule: "word", name: "general" }],
      [sam.id, { rule: "word", name: "general" }],
      [sam.id, { rule: "word", name: "general" }],
      [sam.id, { rule: "word", name: "general" }],
    ]);
    expect(JSON.stringify(server.store.audit.list({ limit: 50 }))).not.toContain("darn");
    // Words without it go.
    expect((await post(sam.token, channelId, { text: "Well, darning." })).status).toBe(201);
  });

  it("refuses an edit that adds it, and keeps the message as it was", async () => {
    await setRules(maya.token, { words: ["darn"] });
    const sent = await post(sam.token, general(), { text: "Hello" });
    const refused = await edit(sam.token, sent.data.message.id, "Hello, darn", "Hello");
    expect(refused).toEqual({ status: 403, data: expect.objectContaining(WORD_REFUSAL) });
    expect(texts(general())).toEqual(["Hello"]);
    expect(blocks()).toEqual([[sam.id, { rule: "word", name: "general" }]]);
  });

  it("holds direct messages too, but not owners, admins, or apps unless the rules say", async () => {
    await setRules(maya.token, { words: ["darn"] });
    const dm = await call<{ channel: { id: string } }>("/api/channels", sam.token, "POST", {
      type: "dm",
      memberIds: [maya.id],
    });
    const refused = await post(sam.token, dm.data.channel.id, { text: "darn" });
    expect(refused.data.error).toBe("word_not_allowed");
    // A direct message's audit entry names no conversation.
    expect(blocks()).toEqual([[sam.id, { rule: "word" }]]);
    expect((await post(maya.token, general(), { text: "darn" })).status).toBe(201);
    expect((await post(priya.token, general(), { text: "darn" })).status).toBe(201);

    const made = await call<{ token: string }>("/api/apps", maya.token, "POST", {
      name: "Deployer",
      scopes: APP_SCOPES,
    });
    const app = (text: string) =>
      call("/api/chat.postMessage", made.data.token, "POST", { channel: general(), text });
    expect((await app("darn deploy")).data.ok).toBe(true);
    await setRules(maya.token, { words: ["darn"], appsFollowRules: true });
    expect((await app("darn deploy again")).data).toEqual({
      ok: false,
      error: "word_not_allowed",
    });
  });
});

describe("a flagged word", () => {
  it("posts, and files one report for the admins, flagged by a message rule", async () => {
    await setRules(maya.token, { words: ["darn"], wordAction: "flag" });
    const sent = await post(sam.token, general(), { text: "Well, darn." });
    expect(sent.status).toBe(201);
    const reports = await call("/api/admin/reports", priya.token);
    expect(reports.data.reports).toEqual([
      expect.objectContaining({
        messageId: sent.data.message.id,
        authorId: sam.id,
        reports: [expect.objectContaining({ reporterId: sam.id, reason: "rule", note: "darn" })],
      }),
    ]);
    expect(blocks()).toEqual([]);
    // An edit that keeps the word is not reported again; a new message is.
    expect(
      (await edit(sam.token, sent.data.message.id, "Well, darn it.", "Well, darn.")).status,
    ).toBe(200);
    expect((await call("/api/admin/reports", priya.token)).data.reports).toHaveLength(1);
    const plain = await post(sam.token, general(), { text: "Hello" });
    expect((await edit(sam.token, plain.data.message.id, "darn", "Hello")).status).toBe(200);
    expect((await call("/api/admin/reports", priya.token)).data.reports).toHaveLength(2);
  });
});

describe("links only from members", () => {
  it("refuses a guest's link and lets members' go", async () => {
    await setRules(maya.token, { linksFromMembersOnly: true });
    server.setAccessPolicy("guest_allowed");
    const guest = await call<{ token: string; user: { id: string } }>(
      "/api/auth/guest",
      null,
      "POST",
      { displayName: "Visitor" },
    );
    for (const text of [
      "see https://example.com",
      "<http://spam.example|click>",
      "www.spam.example",
    ])
      expect(await post(guest.data.token, general(), { text })).toEqual({
        status: 403,
        data: expect.objectContaining({
          error: "links_not_allowed",
          message: "Guests can't send links in this workspace. Remove the link to send this.",
        }),
      });
    expect((await post(guest.data.token, general(), { text: "hello there" })).status).toBe(201);
    expect((await post(sam.token, general(), { text: "https://example.com" })).status).toBe(201);
    expect(blocks()).toEqual([
      [guest.data.user.id, { rule: "links", name: "general" }],
      [guest.data.user.id, { rule: "links", name: "general" }],
      [guest.data.user.id, { rule: "links", name: "general" }],
    ]);
  });
});

describe("a limit on mentions", () => {
  it("refuses more people than it allows, each counted once, in posts and edits", async () => {
    await setRules(maya.token, { maxMentions: 2 });
    const many = `<@${maya.id}> <@${priya.id}> <@${sam.id}>`;
    expect(await post(sam.token, general(), { text: many })).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "too_many_mentions",
        message: "A message here can mention 2 people at most.",
      }),
    });
    const twice = `<@${maya.id}> <@${maya.id}> <@${priya.id}>`;
    const sent = await post(sam.token, general(), { text: twice });
    expect(sent.status).toBe(201);
    expect((await edit(sam.token, sent.data.message.id, many, twice)).data.error).toBe(
      "too_many_mentions",
    );
    expect((await post(priya.token, general(), { text: many })).status).toBe(201);
    expect(blocks()).toEqual([
      [sam.id, { rule: "mentions", name: "general" }],
      [sam.id, { rule: "mentions", name: "general" }],
    ]);
  });
});
