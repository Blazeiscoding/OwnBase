import { afterAll, beforeAll, expect, it } from "vitest";
import { endpoints, fillPath, type EndpointSpec } from "@ownbase/protocol";
import { call, fileForm, PNG, seed, type Account, type Seed } from "./accessSeed.js";
import { bodySchema, validBody } from "./schemaBodies.js";

/**
 * Generated from the endpoint table (S2): every route whose path names a
 * conversation, or something in one, is called by a member who is not in
 * that private channel or DM, and by a guest. Each must refuse (403 or 404)
 * and its answer must hold nothing from the private place. Membership is
 * checked inside each handler, so this is the one place a forgotten
 * `requireChannelAccess` shows.
 */

type Target = "conversation" | { elsewhere: string };

/** Routes whose path parameter names a conversation or something in one. */
const CONVERSATION = /^\/api\/(channels|messages|files|link-previews|huddles|scheduled)\/:id(\/|$)/;

/**
 * Routes whose path parameter names something else, and why no outsider
 * check applies. A route in neither list fails the first test below, so a
 * new route has to be placed.
 */
const ELSEWHERE: [pattern: RegExp, reason: string, adminOnly?: true][] = [
  [/^\/api\/admin\//, "admin only: the role check refuses members first", true],
  [/^\/api\/(apps|webhooks|subscriptions)\//, "an app's settings: admin only", true],
  [/^\/api\/commands\/:id$/, "an app's slash command: admin only", true],
  [/^\/api\/commands\/response\/:token$/, "the response token is the credential"],
  [/^\/hooks\/:token$/, "the webhook token is the credential"],
  [/^\/api\/federation\//, "another server's link, checked by its signature"],
  [/^\/api\/users\/:id\//, "a person, whom every member may see"],
  [/^\/api\/(friends|me\/blocks)\/:id$/, "a person, whom every member may see"],
  [/^\/api\/emoji\/:id/, "the workspace's custom emoji, shared by everyone"],
  [/^\/api\/invites\/:code$/, "an invite to the workspace, not to a conversation"],
  [/^\/api\/auth\/sessions\/:id$/, "the caller's own sessions"],
  [/^\/api\/sidebar-sections\/:id$/, "the caller's own sidebar"],
  [/^\/api\/views\/:id\//, "a form an app opened for the caller"],
];

/**
 * Routes that answer an outsider with something other than 403 or 404 on
 * purpose. The answer is still checked for leaks.
 */
const ANSWERS_DIFFERENTLY: Record<string, { status: number; reason: string }> = {
  unsaveMessage: {
    status: 200,
    reason:
      "takes the id off the caller's own saved list, and answers the same for any id, " +
      "so someone who has left a channel can still clear what they saved there",
  },
};

/**
 * GET routes the insider cannot read either with this seed, so the check
 * that the seed is real skips them.
 */
const INSIDER_CANNOT: Record<string, string> = {
  messageGif: "no message in the seed has a GIF",
  filePreview: "the seeded file is text, which has no preview picture",
};

function place(path: string): Target | null {
  if (!path.includes(":")) return null;
  if (CONVERSATION.test(path)) return "conversation";
  const rule = ELSEWHERE.find(([pattern]) => pattern.test(path));
  return rule ? { elsewhere: rule[1] } : null;
}

const table = Object.entries(endpoints as Record<string, EndpointSpec>);
const conversationRoutes = table.filter(([, e]) => place(e.path) === "conversation");

let s: Seed;
beforeAll(async () => {
  s = await seed();
});
afterAll(async () => {
  await s?.stop();
});

it("places every route that has a path parameter", () => {
  const unplaced = table.filter(([, e]) => e.path.includes(":") && !place(e.path));
  expect(unplaced.map(([name, e]) => `${name} ${e.path}`)).toEqual([]);
  const notAdmin = table.filter(([, e]) => {
    const rule = ELSEWHERE.find(([pattern]) => pattern.test(e.path));
    return rule?.[2] && e.access !== "admin" && e.access !== "owner";
  });
  expect(notAdmin.map(([name, e]) => `${name} is ${e.access}`)).toEqual([]);
});

/** One call per route and thing it can name. */
interface Case {
  name: string;
  endpoint: EndpointSpec;
  path: string;
  /** The private place it reaches into. */
  where: "private channel" | "DM";
}

function cases(): Case[] {
  const out: Case[] = [];
  for (const [name, endpoint] of conversationRoutes) {
    for (const where of ["private channel", "DM"] as const) {
      const conversation = where === "DM" ? s.dm : s.secret;
      const fill = (values: Record<string, unknown>) => {
        const names = [...endpoint.path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
        const unknown = names.filter((n) => !(n in values));
        if (unknown.length) throw new Error(`${name}: no seed value for :${unknown.join(", :")}`);
        return fillPath(endpoint.path, values);
      };
      const common = {
        id: conversation.id,
        messageId: conversation.rootId,
        rootId: conversation.rootId,
        userId: s.insider.id,
        seq: 0,
        emoji: "thumbsup",
      };
      // The seed's file, link preview and scheduled message are in the
      // private channel only.
      const inChannel = (id: string) => (where === "DM" ? [] : [fill({ id })]);
      const { path } = endpoint;
      const paths = path.startsWith("/api/messages/")
        ? conversation.messageIds.map((id) => fill({ ...common, id }))
        : path.startsWith("/api/files/")
          ? inChannel(s.secret.fileId)
          : path.startsWith("/api/link-previews/")
            ? inChannel(s.secret.previewId)
            : path.startsWith("/api/scheduled/")
              ? inChannel(s.secret.scheduledId)
              : [fill(common)];
      for (const filled of paths) out.push({ name, endpoint, path: filled, where });
    }
  }
  return out;
}

/** What the caller sends: a body the route's schema takes, so the handler runs. */
async function bodyFor(name: string, endpoint: EndpointSpec, me: Account): Promise<unknown> {
  // Asking to be let in is the request an outsider would actually make.
  if (name === "inviteMember") return { userId: me.id };
  if (endpoint.body === "file") return fileForm();
  if (endpoint.body === "image") return PNG;
  const schema = bodySchema(endpoint);
  if (endpoint.body !== undefined && !schema)
    throw new Error(`${name}: no body for ${endpoint.body}`);
  return schema ? validBody(schema, { known: [me.id] }) : undefined;
}

/** What in an answer would tell an outsider about the private place. */
function leaks(text: string, path: string): string[] {
  const words = s.secrets.filter((word) => text.includes(word));
  const ids = s.privateIds.filter((id) => text.includes(id) && !path.includes(id));
  return [...words, ...ids];
}

it("lets the insider read every GET route the outsider check covers", async () => {
  const unreadable: string[] = [];
  for (const c of cases()) {
    if (c.endpoint.method !== "GET" || INSIDER_CANNOT[c.name]) continue;
    const answer = await call(s.base, "GET", c.path, s.insider.token);
    if (answer.status >= 400) unreadable.push(`${c.name} ${c.path}: ${answer.status}`);
  }
  expect(unreadable).toEqual([]);
});

it("refuses someone outside a private channel or DM on every route that names it", async () => {
  const problems: string[] = [];
  for (const [who, account] of [
    ["outsider", s.outsider],
    ["guest", s.guest],
  ] as const) {
    for (const c of cases()) {
      const answer = await call(
        s.base,
        c.endpoint.method,
        c.path,
        account.token,
        await bodyFor(c.name, c.endpoint, account),
      );
      const expected = ANSWERS_DIFFERENTLY[c.name]?.status;
      const refused = expected ? answer.status === expected : [403, 404].includes(answer.status);
      const leaked = leaks(answer.text, c.path);
      if (!refused || leaked.length) {
        problems.push(
          `${who} ${c.endpoint.method} ${c.path} (${c.name}, ${c.where}): ` +
            `${answer.status}${leaked.length ? ` leaks ${leaked.join(", ")}` : ""} ${answer.text.slice(0, 120)}`,
        );
      }
    }
  }
  expect(problems).toEqual([]);
});
