import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerToClient, User } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/**
 * A status that clears itself (UX-61): set with an end, the server clears it
 * at that time and says so to everyone, as if its owner had cleared it.
 */
const servers: WorkspaceServer[] = [];
const sockets: WebSocket[] = [];
const folders: string[] = [];
afterEach(async () => {
  closeSockets(sockets);
  for (const server of servers.splice(0)) await server.stop();
  for (const folder of folders.splice(0)) removeDir(folder);
});

async function start(dataDir = ":memory:") {
  const { server, base } = await startServer({ dataDir, rateLimits: {} });
  servers.push(server);
  const call = (path: string, token: string, body?: unknown, method = "POST") =>
    harness.request(base, path, { body, method, token });
  const register = (handle: string) => harness.register(base, handle);
  return { server, base, call, register };
}

const listen = (base: string, token: string) => harness.connect(base, token, sockets);

const updates = (frames: ServerToClient[], userId: string): User[] =>
  frames.flatMap((f) =>
    f.type === "event" &&
    f.envelope.event.type === "user.updated" &&
    f.envelope.event.user.id === userId
      ? [f.envelope.event.user]
      : [],
  );

describe("a status that clears itself", () => {
  it("is cleared at its time, and everyone hears so", async () => {
    const { base, call, register } = await start();
    const owner = await register("owner");
    const peer = await register("peer");
    const heard = await listen(base, peer.token);

    const ends = Date.now() + 400;
    const set = await call(
      "/api/me",
      owner.token,
      {
        statusEmoji: "💬",
        statusText: "In a meeting",
        statusExpiresAt: ends,
      },
      "PATCH",
    );
    expect(set.status).toBe(200);
    expect(set.body.user).toMatchObject({ statusText: "In a meeting", statusExpiresAt: ends });

    await expect
      .poll(() => updates(heard, owner.id).at(-1), { timeout: 3_000 })
      .toMatchObject({ statusText: "", statusEmoji: "" });
    expect(updates(heard, owner.id).at(-1)).not.toHaveProperty("statusExpiresAt");
    const me = await call("/api/me", owner.token, undefined, "GET");
    expect(me.body.user).toMatchObject({ statusText: "", statusEmoji: "" });
    expect(me.body.user).not.toHaveProperty("statusExpiresAt");
  });

  it("clears as the server starts a status that ended while it was stopped", async () => {
    const folder = tempDir("status");
    folders.push(folder);
    const first = await start(folder);
    const owner = await first.register("owner");
    await first.call(
      "/api/me",
      owner.token,
      {
        statusText: "On holiday",
        statusExpiresAt: Date.now() + 300,
      },
      "PATCH",
    );
    await first.server.stop();
    servers.splice(servers.indexOf(first.server), 1);
    await new Promise((resolve) => setTimeout(resolve, 500));

    const second = await start(folder);
    await expect
      .poll(
        async () =>
          (await second.call("/api/me", owner.token, undefined, "GET")).body.user.statusText,
      )
      .toBe("");
  });
});
