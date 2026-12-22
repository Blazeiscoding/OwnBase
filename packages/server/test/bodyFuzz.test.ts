import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import * as fc from "fast-check";
import { endpoints, fillPath, type EndpointSpec } from "@ownbase/protocol";
import { call, seed, type Seed } from "./accessSeed.js";
import { bodies, bodySchema } from "./schemaBodies.js";

/**
 * Generated bodies for every endpoint that reads JSON (S2): ones its schema
 * takes, edge values and wrong ones, sent by the owner, who may call nearly
 * all of them. Whatever arrives, the server never answers 500, never hangs,
 * and never takes a body its schema refuses.
 *
 * 50 runs an endpoint with a fixed seed; FUZZ_RUNS and FUZZ_SEED change both.
 */

// Nothing a generated body names is ever reached: every call out is refused
// at once, as an unreachable address would be, and every name the push check
// looks up is private.
vi.mock("node:http", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:http")>();
  return { ...real, default: { ...real, request: unreachable }, request: unreachable };
});
vi.mock("node:https", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:https")>();
  return { ...real, default: { ...real, request: unreachable }, request: unreachable };
});
vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns/promises")>();
  const lookup = async () => [{ address: "10.0.0.1", family: 4 }];
  return { ...real, default: { ...real, lookup }, lookup };
});

function unreachable() {
  const request = new PassThrough() as PassThrough & { setTimeout: () => unknown };
  request.setTimeout = () => request;
  setImmediate(() =>
    request.destroy(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" })),
  );
  return request;
}

const RUNS = Number(process.env.FUZZ_RUNS) || 50;
const SEED = Number(process.env.FUZZ_SEED) || 20261220;
/** Room for the slowest endpoint's runs, sign-ins among them, on a busy machine. */
const TIME_LIMIT_MS = Math.max(30_000, RUNS * 200);
/** Longer than any answer takes here; a request still open then has hung. */
const HANG_MS = 5000;

let s: Seed;
/** What some paths name besides the seed's conversations, by path prefix. */
let named: [prefix: string, id: string][];

beforeAll(async () => {
  s = await seed();
  const as = async (path: string, body: unknown, token = s.owner.token) => {
    const answer = await call(s.base, "POST", path, token, body);
    if (answer.status >= 300) throw new Error(`${path}: ${answer.status} ${answer.text}`);
    return answer.data;
  };
  await as(`/api/messages/${s.secret.pollId}/report`, { reason: "spam" }, s.insider.token);
  const reports = await call(s.base, "GET", "/api/admin/reports", s.owner.token);
  const later = await as(`/api/channels/${s.general}/scheduled`, {
    text: "Later",
    sendAt: Date.now() + 86_400_000,
  });
  named = [
    ["/api/channels/", s.secret.id],
    ["/api/messages/:id/poll/", s.secret.pollId],
    ["/api/messages/", s.secret.rootId],
    ["/api/huddles/", s.secret.id],
    // The owner's own, which they may change.
    ["/api/scheduled/", later.scheduled.id],
    ["/api/admin/users/", s.insider.id],
    ["/api/admin/reports/", reports.data.reports[0].messageId],
    [
      "/api/admin/groups/",
      (await as("/api/admin/groups", { handle: "fuzzers", name: "F" })).group.id,
    ],
    ["/api/apps/", (await as("/api/apps", { name: "Fuzz app", scopes: [] })).app.id],
    ["/api/sidebar-sections/", (await as("/api/sidebar-sections", { name: "Fuzz" })).section.id],
  ];
});
afterAll(async () => {
  await s?.stop();
});

/** The path with each parameter naming something real, so the body is read. */
function pathOf(endpoint: EndpointSpec): string {
  const { path } = endpoint;
  return fillPath(path, {
    id: named.find(([prefix]) => path.startsWith(prefix))?.[1] ?? "unknown",
    userId: s.insider.id,
    messageId: s.secret.rootId,
    rootId: s.secret.rootId,
    code: "unknown",
    token: "unknown",
  });
}

const fuzzed = Object.entries(endpoints as Record<string, EndpointSpec>).filter(
  ([, endpoint]) => bodySchema(endpoint) !== null,
);

it.each(fuzzed)(
  "answers %s without a 500, a hang or a refused body taken",
  async (name, e) => {
    const schema = bodySchema(e)!;
    const path = pathOf(e);
    const known = [s.insider.id, s.outsider.id, s.secret.id, s.secret.rootId, s.general];
    await fc.assert(
      fc.property(bodies(schema, { known }), async (generated) => {
        // What arrives is the JSON text, which drops undefined and -0.
        const sent: unknown = JSON.parse(JSON.stringify(generated) ?? "null");
        const answer = await call(s.base, e.method, path, s.owner.token, sent, HANG_MS);
        // 502 is what the server says when a service it asked gave no answer,
        // as none does here: a model, a mail server, another workspace.
        if (answer.status !== 502) expect(answer.status, answer.text).toBeLessThan(500);
        // As route.ts reads it: an endpoint whose body is optional takes no
        // body, which JSON's null is, as {}.
        const read = sent === null && e.bodyOptional ? {} : sent;
        if (!schema.safeParse(read).success) {
          expect(answer.status, `${name} took a body its schema refuses`).toBeGreaterThanOrEqual(
            400,
          );
        }
      }),
      { numRuns: RUNS, seed: SEED, endOnFailure: true },
    );
    // Nothing sent may end the owner's own session, or later endpoints would
    // only be answered with 401s.
    expect((await call(s.base, "GET", "/api/me", s.owner.token)).status).toBe(200);
  },
  TIME_LIMIT_MS,
);
