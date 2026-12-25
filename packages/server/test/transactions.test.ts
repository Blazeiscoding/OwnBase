import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { WorkspaceServer } from "../src/server.js";
import { APP_SCOPES, PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import * as harness from "./harness.js";
import { closeSockets, startServer } from "./harness.js";

let server: WorkspaceServer;
let base: string;
let token: string;
const sockets: WebSocket[] = [];

/**
 * A signed-in device. `heard` gives what it was told since the last call,
 * once the server has answered a ping, so everything a request sent before
 * its answer has arrived.
 */
async function device(auth = token) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerToClient));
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
  let seen = frames.length;
  const heard = async () => {
    const from = frames.length;
    ws.send(JSON.stringify({ type: "ping" }));
    await expect.poll(() => frames.slice(from).some((f) => f.type === "pong")).toBe(true);
    const told = frames.slice(seen).filter((f) => f.type !== "pong");
    seen = frames.length;
    return told;
  };
  await heard();
  return { ws, heard };
}

const request = (path: string, body?: unknown, method = "POST", auth = token) =>
  harness.request(base, path, { body, method, token: auth });
const register = (handle: string, inviteCode?: string) =>
  request("/api/auth/register", {
    handle,
    displayName: handle,
    password: "password123",
    inviteCode,
  });
async function owner() {
  const result = await register("owner");
  token = result.body.token;
  return result.body.user as { id: string };
}
function failEvent(number = 1) {
  const append = server.store.appendEvent.bind(server.store);
  let calls = 0;
  return vi.spyOn(server.store, "appendEvent").mockImplementation((...args) => {
    if (++calls === number) throw new Error("injected event write failure");
    return append(...args);
  });
}
beforeEach(async () => {
  token = "";
  ({ server, base } = await startServer({
    dataDir: ":memory:",
    rateLimits: {},
  }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  closeSockets(sockets);
  await server.stop();
});

describe("atomic registration", () => {
  it("restores the claim, owner, default channel and events when session creation fails", async () => {
    const claim = server.store.getMeta("claim_code");
    vi.spyOn(server.store.accounts, "createSession").mockImplementationOnce(() => {
      throw new Error("session write failed");
    });
    expect((await register("owner")).status).toBe(500);
    expect(server.store.people.count()).toBe(0);
    expect(server.store.channels.byName("general")).toBeNull();
    expect(server.store.getMeta("claim_code")).toBe(claim);
    expect(server.store.currentSeq()).toBe(0);
    expect((await register("owner")).body.user.role).toBe("owner");
  });

  it("returns a consumed invitation when a later registration write fails", async () => {
    await owner();
    server.setAccessPolicy("invite_only");
    const code = (await request("/api/invites", { maxUses: 1 })).body.invite.code;
    const seq = server.store.currentSeq();
    const watching = await device();
    vi.spyOn(server.store.accounts, "createSession").mockImplementationOnce(() => {
      throw new Error("session write failed");
    });
    expect((await register("guest", code)).status).toBe(500);
    expect(server.store.accounts.getInvite(code)!.uses).toBe(0);
    expect(server.store.people.authByHandle("guest")).toBeNull();
    expect(server.store.currentSeq()).toBe(seq);
    expect(await watching.heard()).toEqual([]);
    expect((await register("guest", code)).status).toBe(201);
    expect(server.store.accounts.getInvite(code)!.uses).toBe(1);
  });

  it("allows exactly one concurrent registration to consume the final invite use", async () => {
    await owner();
    server.setAccessPolicy("invite_only");
    const code = (await request("/api/invites", { maxUses: 1 })).body.invite.code;
    const results = await Promise.all([register("one", code), register("two", code)]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 403]);
    expect(server.store.accounts.getInvite(code)!.uses).toBe(1);
    expect(server.store.people.count()).toBe(2);
  });
});

describe("atomic channel and account changes", () => {
  // The second event failing means the first, already written, must go too.
  it("rolls back founding channel members and events when a later event fails", async () => {
    await owner();
    const seq = server.store.currentSeq();
    const watching = await device();
    const failure = failEvent(2);
    expect((await request("/api/channels", { type: "private", name: "private-room" })).status).toBe(
      500,
    );
    expect(server.store.channels.byName("private-room")).toBeNull();
    expect(server.store.currentSeq()).toBe(seq);
    expect(await watching.heard()).toEqual([]);
    failure.mockRestore();
    expect((await request("/api/channels", { type: "private", name: "private-room" })).status).toBe(
      201,
    );
  });

  it("does not grant private access or announce an invitation that rolled back", async () => {
    await owner();
    const guest = (await register("guest")).body;
    const channel = (await request("/api/channels", { type: "private", name: "private-room" })).body
      .channel;
    const guests = await device(guest.token);
    failEvent();
    expect(
      (await request(`/api/channels/${channel.id}/invite-member`, { userId: guest.user.id }))
        .status,
    ).toBe(500);
    expect(server.store.channels.isMember(channel.id, guest.user.id)).toBe(false);
    expect(await guests.heard()).toEqual([]);
  });

  it("retains membership and live access when a departure cannot be recorded", async () => {
    const me = await owner();
    const channel = (await request("/api/channels", { type: "private", name: "private-room" })).body
      .channel;
    const mine = await device();
    failEvent();
    expect((await request(`/api/channels/${channel.id}/leave`)).status).toBe(500);
    expect(server.store.channels.isMember(channel.id, me.id)).toBe(true);
    expect(await mine.heard()).toEqual([]);
  });

  it("restores revoked sessions and never disconnects a rolled-back deactivation", async () => {
    await owner();
    const guest = (await register("guest")).body;
    const guests = await device(guest.token);
    failEvent();
    expect(
      (await request(`/api/admin/users/${guest.user.id}`, { deactivated: true }, "PATCH")).status,
    ).toBe(500);
    expect(server.store.people.get(guest.user.id)!.deactivated).toBe(false);
    expect((await request("/api/me", undefined, "GET", guest.token)).status).toBe(200);
    // Still connected, and told nothing.
    expect(await guests.heard()).toEqual([]);
    expect(guests.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe("atomic messages and integrations", () => {
  // Every message change commits through the same path; one change and one
  // removal stand for the reactions and pins too.
  it.each(["edit", "delete"])("rolls back %s when its event fails", async (action) => {
    await owner();
    const channelId = server.store.channels.byName("general")!.id;
    const message = (await request(`/api/channels/${channelId}/messages`, { text: "original" }))
      .body.message;
    const before = server.store.messages.get(message.id);
    const seq = server.store.currentSeq();
    const watching = await device();
    failEvent();
    const edit = action === "edit";
    expect(
      (
        await request(
          `/api/messages/${message.id}`,
          edit ? { text: "changed", expectedText: "original" } : undefined,
          edit ? "PATCH" : "DELETE",
        )
      ).status,
    ).toBe(500);
    expect(server.store.messages.get(message.id)).toEqual(before);
    expect(server.store.currentSeq()).toBe(seq);
    expect(await watching.heard()).toEqual([]);
  });

  it("restores all app resources if deletion fails after removing them", async () => {
    await owner();
    const app = (await request("/api/apps", { name: "Test App", scopes: APP_SCOPES })).body.app;
    const channelId = server.store.channels.byName("general")!.id;
    const hook = (await request(`/api/apps/${app.id}/webhooks`, { channelId })).body.webhook;
    const remove = server.store.apps.delete.bind(server.store);
    vi.spyOn(server.store.apps, "delete").mockImplementationOnce((id) => {
      remove(id);
      throw new Error("final write failed");
    });
    expect((await request(`/api/apps/${app.id}`, undefined, "DELETE")).status).toBe(500);
    expect(server.store.apps.get(app.id)).toEqual(app);
    expect(server.store.apps.listWebhooks(app.id)).toEqual([hook]);
  });
});

describe("a full disk", () => {
  it("reports the write that filled it, and the next transaction still runs", () => {
    const { db } = server.store;
    const pages = (db.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
    // A database allowed only a few more pages fills as a disk does: SQLite
    // rolls the transaction back itself before the error reaches the store.
    db.exec(`PRAGMA max_page_count = ${pages + 2}`);
    expect(() =>
      server.store.transaction(() => server.store.setMeta("filler", "x".repeat(200_000))),
    ).toThrow("database or disk is full");
    expect(db.isTransaction).toBe(false);
    db.exec("PRAGMA max_page_count = 1073741823");
    server.store.transaction(() => server.store.setMeta("after", "fits"));
    expect(server.store.getMeta("after")).toBe("fits");
    expect(server.store.getMeta("filler")).toBeNull();
  });
});
