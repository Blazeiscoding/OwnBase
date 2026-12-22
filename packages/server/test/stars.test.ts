import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import WebSocket from "ws";
import type { ReadySnapshot, ServerToClient } from "@ownbase/protocol";
import { openDb, openDbAtVersion } from "../src/db.js";
import { Store } from "../src/store.js";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { closeSockets, removeDir, startServer, tempDir } from "./harness.js";

/**
 * A starred conversation (UX-20): one member's own choice, kept with their
 * membership beside muting, and told to their other devices only.
 */
const servers: WorkspaceServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  closeSockets(sockets);
  for (const server of servers.splice(0)) await server.stop();
});

async function start() {
  const { server, base } = await startServer({ dataDir: ":memory:", rateLimits: {} });
  servers.push(server);
  const call = (path: string, token: string, body?: unknown, method = "POST") =>
    harness.request(base, path, { body, method, token });
  const register = (handle: string) => harness.register(base, handle);
  const star = (channelId: string, token: string, body: unknown) =>
    call(`/api/channels/${channelId}/prefs`, token, body, "PATCH");
  return { server, base, call, register, star };
}

/** A socket signed in as the token's account, with every frame it hears. */
const listen = (base: string, token: string) => harness.connect(base, token, sockets);

const ready = (frames: ServerToClient[]) =>
  frames.find((f): f is ReadySnapshot => f.type === "ready")!;

describe("a starred conversation", () => {
  let ctx: Awaited<ReturnType<typeof start>>;
  let owner: { token: string; id: string };
  let peer: { token: string; id: string };
  let general: string;

  beforeEach(async () => {
    ctx = await start();
    owner = await ctx.register("owner");
    peer = await ctx.register("peer");
    const { body } = await ctx.call("/api/channels", owner.token, undefined, "GET");
    general = (body.channels as { id: string; name: string }[]).find(
      (c) => c.name === "general",
    )!.id;
  });

  it("is kept for the account that starred it, and nobody else", async () => {
    const starred = await ctx.star(general, owner.token, { starred: true });
    expect(starred.status).toBe(200);
    expect(starred.body.prefs).toEqual({
      notifyLevel: "mentions",
      notifyChosen: false,
      muted: false,
      starred: true,
      sectionId: null,
      hiddenSeq: null,
    });
    expect(ctx.server.store.channels.prefs(general, owner.id)?.starred).toBe(true);
    expect(ctx.server.store.channels.prefs(general, peer.id)?.starred).toBe(false);

    // Each account's snapshot carries its own.
    const mine = ready(await listen(ctx.base, owner.token));
    expect(mine.memberships.find((m) => m.channelId === general)?.prefs.starred).toBe(true);
    const theirs = ready(await listen(ctx.base, peer.token));
    expect(theirs.memberships.find((m) => m.channelId === general)?.prefs.starred).toBe(false);
  });
});

describe("upgrading a workspace to stars (v40)", () => {
  let dir: string;
  beforeEach(() => {
    dir = tempDir("stars");
  });
  afterEach(() => removeDir(dir));

  it("keeps every member's choices and stars nothing", () => {
    const file = join(dir, "workspace.db");
    const older = openDbAtVersion(file, 39);
    older.exec(`
      INSERT INTO users (id, handle, display_name, password_hash, salt, created_at)
        VALUES ('U1', 'owner', 'Owner', '', '', 0), ('U2', 'peer', 'Peer', '', '', 0);
      INSERT INTO channels (id, type, name, creator_id, created_at)
        VALUES ('C1', 'public', 'general', 'U1', 0);
      INSERT INTO channel_members (channel_id, user_id, joined_at, notify_level, muted)
        VALUES ('C1', 'U1', 0, 'all', 1), ('C1', 'U2', 0, 'mentions', 0);
    `);
    older.close();

    const db = openDb(file, undefined, { backupBeforeUpgrade: false });
    try {
      const store = new Store(db);
      expect(store.channels.prefs("C1", "U1")).toEqual({
        notifyLevel: "all",
        notifyChosen: true,
        muted: true,
        starred: false,
        sectionId: null,
        hiddenSeq: null,
      });
      expect(store.channels.memberships("U2")[0]?.prefs).toEqual({
        notifyLevel: "mentions",
        notifyChosen: false,
        muted: false,
        starred: false,
        sectionId: null,
        hiddenSeq: null,
      });
      expect(store.channels.setPrefs("C1", "U2", { starred: true })?.starred).toBe(true);
      expect(store.channels.prefs("C1", "U1")?.starred).toBe(false);
    } finally {
      db.close();
    }
  });
});
