import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/**
 * A handshake's presence names who is online, and leaves everyone else out
 * (OPT-13): clients read a missing account as offline, and listing every
 * account cost a second read of all of them on each connect.
 */
let server: WorkspaceServer | undefined;
let directory: string;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  directory = tempDir("snapshot-presence");
  ({ server, base } = await startServer({
    dataDir: directory,
  }));
});

afterEach(async () => {
  closeSockets(sockets);
  await server?.stop();
  server = undefined;
  removeDir(directory);
});

const register = (handle: string) => harness.register(base, handle);

const ready = async (token: string) =>
  (await harness.connect(base, token, sockets)).find((f) => f.type === "ready") as Extract<
    ServerToClient,
    { type: "ready" }
  >;

describe("presence in a handshake", () => {
  it("names who is online, the reader included, and leaves out everyone else", async () => {
    const ana = await register("ana");
    const ben = await register("ben");
    await register("cai");

    expect((await ready(ana.token)).presence).toEqual({ [ana.id]: "online" });
    const snapshot = await ready(ben.token);
    expect(snapshot.presence).toEqual({ [ana.id]: "online", [ben.id]: "online" });
    // The accounts are all still there to be shown, as offline.
    expect(snapshot.users.map((u) => u.handle).sort()).toEqual(["ana", "ben", "cai"]);
  });

  it("says who set themselves away, without asking about each person online", async () => {
    const ana = await register("ana");
    const ben = await register("ben");
    const cai = await register("cai");
    await ready(ana.token);
    await ready(ben.token);
    await harness.request(base, "/api/me", {
      method: "PATCH",
      token: ben.token,
      body: { away: true },
    });

    const asked = vi.spyOn(server!.store.people, "isAway");
    expect((await ready(cai.token)).presence).toEqual({
      [ana.id]: "online",
      [ben.id]: "away",
      [cai.id]: "online",
    });
    expect(asked.mock.calls.flat()).not.toContain(ana.id);
  });
});
