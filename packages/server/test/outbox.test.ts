import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ID, type ServerToClient } from "@ownbase/protocol";
import { Outbox, type OutboxSink } from "../src/events/outbox.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import { startServer } from "./harness.js";

/** What reached a fake gateway, in order. */
function sink(online: ID[]) {
  const told: string[] = [];
  const out: OutboxSink = {
    isOnline: (id) => online.includes(id),
    anyoneOnline: () => online.length > 0,
    tellPerson: (id, event) => void told.push(`${id} ${event.type}`),
    tellAdmins: (event) => void told.push(`admins ${event.type}`),
    updateChannelAccess: (channel, id) => void told.push(`${id} access ${channel}`),
  };
  return { out, told };
}

function outbox(online: ID[], members: Record<ID, ID[]> = {}) {
  const reads = { members: 0, counts: [] as ID[] };
  const box = new Outbox({
    memberIds: (channelId) => (reads.members++, members[channelId] ?? []),
    unreadMentionCounts: (userId) => (reads.counts.push(userId), {}),
  });
  const { out, told } = sink(online);
  box.connect(out, (err) => {
    throw err;
  });
  return { box, told, reads };
}

describe("the outbox", () => {
  it("sends at once outside a change, and only once a change commits inside one", () => {
    const { box, told } = outbox(["U1"]);
    box.person("U1", { type: "scheduled" });
    expect(told).toEqual(["U1 scheduled"]);
    box.begin();
    box.person("U1", { type: "saved", messageId: "M1", saved: true });
    expect(told).toHaveLength(1);
    box.commit();
    expect(told).toEqual(["U1 scheduled", "U1 saved"]);
  });

  it("tells nobody of a change that was rolled back", () => {
    const { box, told } = outbox(["U1"]);
    const mark = box.begin();
    box.person("U1", { type: "saved", messageId: "M1", saved: true });
    box.access("C1", "U1");
    box.mentions(["U1"]);
    box.rollback(mark);
    box.person("U1", { type: "scheduled" });
    expect(told).toEqual(["U1 scheduled"]);
  });

  it("sends what goes ahead first, then the rest, then mention counts once each", () => {
    const { box, told } = outbox(["U1", "U2"]);
    box.hold(() => {
      box.begin();
      box.mentions(["U1", "U2"]);
      box.person("U1", { type: "scheduled" });
      box.access("C1", "U2");
      box.person("U1", { type: "poll.choices", messageId: "M1", choices: [0] }, { ahead: true });
      box.mentions(["U1"]);
      box.commit();
      expect(told).toEqual([]);
      box.flushAhead();
      expect(told).toEqual(["U2 access C1", "U1 poll.choices"]);
      told.push("event frames");
    });
    expect(told).toEqual([
      "U2 access C1",
      "U1 poll.choices",
      "event frames",
      "U1 scheduled",
      "U1 mentions",
      "U2 mentions",
    ]);
  });

  it("recounts a conversation's members from the audience its change already read (F10)", () => {
    const { box, told, reads } = outbox(["U1", "U3"], { C1: ["U1", "U2", "U3"] });
    box.hold(
      () => {
        box.begin();
        box.mentionsIn("C1");
        box.mentionsIn("C1");
        box.commit();
      },
      new Map([["C1", new Set(["U1", "U2"])]]),
    );
    expect(reads.members).toBe(0);
    expect(told).toEqual(["U1 mentions"]);

    box.mentionsIn("C1");
    expect(reads.members).toBe(1);
    expect(told).toEqual(["U1 mentions", "U1 mentions", "U3 mentions"]);
  });
});

describe("recounting more than four people", () => {
  const CROWD = ["U1", "U2", "U3", "U4", "U5", "U6", "U7"];
  /** What the outbox takes the time to be; each count below takes 3 ms of it. */
  let clock: number;
  let online: ID[];
  let counted: ID[];
  let told: string[];
  let failures: string[];
  let box: Outbox;
  /** Everything queued for this turn of the event loop has run: one slice. */
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    online = [...CROWD];
    counted = [];
    failures = [];
    const gateway = sink(online);
    told = gateway.told;
    box = new Outbox({
      memberIds: () => [...CROWD, "U8"],
      unreadMentionCounts: (userId) => {
        counted.push(userId);
        clock += 3;
        if (userId === "U2") throw new Error("no count for U2");
        return {};
      },
    });
    box.connect(gateway.out, (err, what) => failures.push(`${what}: ${String(err)}`));
  });
  afterEach(() => {
    box.close();
    vi.restoreAllMocks();
  });

  it("counts them once each after the send, in slices of 8 ms, past a count that fails", async () => {
    box.mentionsIn("C1");
    // Someone else writes @channel before the first is counted: one wait for both.
    box.mentionsIn("C1");
    expect(counted).toEqual([]);
    await turn();
    expect(counted).toEqual(["U1", "U2", "U3"]);
    await turn();
    expect(counted).toEqual(["U1", "U2", "U3", "U4", "U5", "U6"]);
    await turn();
    await turn();
    expect(counted).toEqual(CROWD);
    expect(told).toEqual(CROWD.filter((id) => id !== "U2").map((id) => `${id} mentions`));
    expect(failures).toEqual(["mentions: Error: no count for U2"]);
  });

  it("counts whoever reads meanwhile at once and only then, and skips whoever left", async () => {
    box.mentionsIn("C1");
    box.mentions(["U7"]);
    expect(told).toEqual(["U7 mentions"]);
    await turn();
    online.splice(online.indexOf("U5"), 1);
    for (let i = 0; i < 4; i++) await turn();
    expect(counted).toEqual(["U7", "U1", "U2", "U3", "U4", "U6"]);
  });
});

describe("a store write", () => {
  let server: WorkspaceServer;
  const sockets: WebSocket[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const ws of sockets.splice(0)) ws.terminate();
    await server.stop();
  });

  it("tells the account's devices once committed, and nothing when its change is undone", async () => {
    server = await createWorkspaceServer({
      dataDir: ":memory:",
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      rateLimits: false,
    });
    const base = `http://127.0.0.1:${server.port}`;
    const registered = (await (
      await fetch(`${base}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "sam", displayName: "Sam", password: "password123" }),
      })
    ).json()) as { token: string; user: { id: ID } };
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    sockets.push(ws);
    const frames: ServerToClient[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as ServerToClient));
    ws.on("open", () =>
      ws.send(
        JSON.stringify({
          type: "hello",
          token: registered.token,
          lastSeq: null,
          protocolVersion: PROTOCOL_VERSION,
        }),
      ),
    );
    await expect.poll(() => frames.some((f) => f.type === "synced")).toBe(true);
    const me = registered.user.id;
    const store = server.store;

    expect(() =>
      store.transaction(() => {
        store.channels.setNotifyDefault(me, "all");
        throw new Error("undone");
      }),
    ).toThrow("undone");
    store.channels.setNotifyDefault(me, "nothing");

    const told = () =>
      frames.flatMap((f) =>
        f.type === "ephemeral" && f.event.type === "notify.default" ? [f.event.level] : [],
      );
    await expect.poll(told).toEqual(["nothing"]);
  });

  it("drops whoever still waits to be recounted once it stops, before its database closes", async () => {
    ({ server } = await startServer({ dataDir: ":memory:" }));
    // One count fills a slice, so the crowd outlasts the stopping of the server.
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (clock += 10));
    const crowd = Array.from({ length: 50_000 }, (_, i) => `U${i}`);
    const failures: unknown[] = [];
    let told = 0;
    server.store.outbox.connect(
      { ...sink([]).out, isOnline: () => true, tellPerson: () => void told++ },
      (err) => failures.push(err),
    );
    server.store.outbox.mentions(crowd);
    await server.stop();
    const before = told;
    // A recount left waiting would come in one of the next turns.
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(failures).toEqual([]);
    expect(told).toBe(before);
    expect(told).toBeLessThan(crowd.length);
  });
});
