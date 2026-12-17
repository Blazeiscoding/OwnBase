import { Writable } from "node:stream";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";
import { bytes, endpoint, json, type Role, type User } from "@ownbase/protocol";
import { createHttp } from "../src/core/http.js";
import { createRouter } from "../src/route.js";
import { hashToken } from "../src/auth.js";

/**
 * Every REST route is registered from its declaration: who may call it, what
 * it reads, and what it answers come from there, and nowhere else.
 */

const declared = {
  guests: endpoint({
    method: "GET",
    path: "/api/test/guests",
    access: "guest",
    answer: json<{ id: string }>(),
  }),
  members: endpoint({
    method: "POST",
    path: "/api/test/members/:id",
    access: "member",
    body: z.object({ count: z.number().int() }),
    answer: json<{ id: string; count: number }>(),
  }),
  admins: endpoint({
    method: "GET",
    path: "/api/test/admins",
    access: "admin",
    answer: json<{ ok: true }>(),
  }),
  export: endpoint({
    method: "GET",
    path: "/api/test/export",
    access: "admin",
    confirm: true,
    ticket: true,
    query: "downloadQuery",
    answer: bytes,
  }),
  password: endpoint({
    method: "POST",
    path: "/api/test/password",
    access: "member",
    whileLocked: true,
    answer: json<{ ok: true }>(),
  }),
  broken: endpoint({
    method: "GET",
    path: "/api/test/broken/:id",
    access: "member",
    answer: json<{ ok: true }>(),
  }),
};

const person = (id: string, role: Role) => ({ id, role }) as User;
const people: Record<string, User> = {
  guest: person("G", "guest"),
  member: person("M", "member"),
  admin: person("A", "admin"),
  locked: person("L", "member"),
};

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function server(app: FastifyInstance = Fastify(), confirmed = true) {
  apps.push(app);
  const { route, ticketFor } = createRouter({
    app,
    sessionUser: (tokenHash) =>
      Object.entries(people).find(([token]) => hashToken(token) === tokenHash)?.[1] ?? null,
    mustChangePassword: (id) => id === "L",
    confirmedLately: () => confirmed,
    appForToken: () => null,
    appForAppLevelToken: () => null,
  });
  route(declared.guests, async ({ user }) => ({ id: user.id }));
  route(declared.members, async ({ user, body }) => ({ id: user.id, count: body.count }));
  route(declared.admins, async () => ({ ok: true }));
  route(declared.password, async () => ({ ok: true }));
  route(declared.export, async ({ reply }) => reply.send({ ok: true }));
  app.get("/ticket", async (req) => ticketFor(req, people.admin!, declared.export, {}));
  route(declared.broken, async () => {
    throw new Error("the disk read failed");
  });
  return app;
}

const call = async (
  app: ReturnType<typeof Fastify>,
  method: "GET" | "POST",
  url: string,
  who?: string,
  body?: unknown,
) => {
  const res = await app.inject({
    method,
    url,
    headers: who ? { authorization: `Bearer ${who}` } : {},
    ...(body === undefined ? {} : { payload: body as object }),
  });
  return { status: res.statusCode, data: res.json() as Record<string, unknown> };
};

describe("a declared route", () => {
  it("lets in whom it declares, and refuses everyone else in one shape", async () => {
    const app = server();
    expect(await call(app, "GET", "/api/test/guests")).toMatchObject({
      status: 401,
      data: { error: "unauthorized" },
    });
    expect((await call(app, "GET", "/api/test/guests", "guest")).data).toEqual({ id: "G" });
    expect(await call(app, "POST", "/api/test/members/1", "guest", { count: 1 })).toMatchObject({
      status: 403,
      data: { error: "guest_not_allowed" },
    });
    expect((await call(app, "POST", "/api/test/members/1", "member", { count: 2 })).data).toEqual({
      id: "M",
      count: 2,
    });
    expect((await call(app, "GET", "/api/test/admins", "member")).data.error).toBe("admin_only");
    expect((await call(app, "GET", "/api/test/admins", "admin")).status).toBe(200);
  });

  it("refuses an account that must choose a new password, but for what it declares open", async () => {
    const app = server();
    expect(await call(app, "GET", "/api/test/guests", "locked")).toMatchObject({
      status: 403,
      data: { error: "password_change_required" },
    });
    expect((await call(app, "POST", "/api/test/password", "locked")).status).toBe(200);
  });

  it("asks for a recent proof where it declares so, which the ticket for a download already had", async () => {
    const app = server(Fastify(), false);
    expect(await call(app, "GET", "/api/test/export", "admin")).toMatchObject({
      status: 403,
      data: { error: "confirm_required" },
    });
    expect((await call(app, "GET", "/api/test/export", "member")).data.error).toBe("admin_only");
    const { token } = (await call(app, "GET", "/ticket", "admin")).data;
    expect((await call(app, "GET", `/api/test/export?download=${String(token)}`)).status).toBe(200);
  });

  it("refuses a body its schema does not take, before the handler sees it", async () => {
    const app = server();
    for (const body of [{ count: "2" }, { count: 1.5 }, {}]) {
      expect(await call(app, "POST", "/api/test/members/1", "member", body)).toMatchObject({
        status: 400,
        data: { error: "invalid_request" },
      });
    }
  });
});

describe("a request that fails unexpectedly", () => {
  it("answers with an id that finds its error in the log, in every run of the server", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const ids: unknown[] = [];
    for (let run = 0; run < 2; run++) {
      const { app } = await createHttp({ logger: { stream }, maxFileSize: 1024 });
      server(app);
      const { status, data } = await call(app, "GET", "/api/test/broken/7", "member");
      expect(status).toBe(500);
      expect(data).toEqual({ error: "internal", requestId: expect.any(String) });
      ids.push(data.requestId);
    }
    expect(new Set(ids).size).toBe(2);

    const failures = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.msg === "request failed");
    expect(failures).toEqual(
      ids.map((reqId) =>
        expect.objectContaining({
          reqId,
          method: "GET",
          route: "/api/test/broken/:id",
          err: expect.objectContaining({ message: "the disk read failed" }),
        }),
      ),
    );
  });
});

describe("a route registered without a declaration", () => {
  it("is refused when it is added", () => {
    const app = server();
    expect(() => app.get("/api/test/undeclared", async () => ({}))).toThrow(
      "GET /api/test/undeclared is not a declared endpoint",
    );
    expect(() => app.post("/hooks/undeclared", async () => ({}))).toThrow();
  });
});
