import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type Message, type Poll, type ServerToClient } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/** Polls (E6): made, voted on, closed, kept from those who cannot read them, and dropped. */
let server: WorkspaceServer | undefined;
let dataDir: string;
let base: string;
let owner: { token: string; id: string };
let peer: { token: string; id: string };
let channelId: string;
const sockets: WebSocket[] = [];

async function start() {
  server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
}

async function stop() {
  for (const ws of sockets.splice(0)) ws.terminate();
  await server?.stop();
  server = undefined;
}

async function request(path: string, body?: unknown, method = "POST", auth = owner.token) {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${auth}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function connect(auth: string) {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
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
  return frames;
}

const ready = (frames: ServerToClient[]) => frames.find((f) => f.type === "ready") as any;
/** The polls this socket was told about, oldest first. */
const pollUpdates = (frames: ServerToClient[]) =>
  frames.flatMap((f) =>
    f.type === "event" && f.envelope.event.type === "message.updated" && f.envelope.event.pollOnly
      ? [f.envelope.event.message]
      : [],
  );
/** What this socket was told its account chose, oldest first. */
const choicesTold = (frames: ServerToClient[]) =>
  frames.flatMap((f) =>
    f.type === "ephemeral" && f.event.type === "poll.choices" ? [f.event] : [],
  );

let nonce = 0;
const ask = (
  question: string,
  poll: { options: string[]; multiple?: boolean; anonymous?: boolean },
  auth = owner.token,
  channel = channelId,
  extra: Record<string, unknown> = {},
) =>
  request(
    `/api/channels/${channel}/messages`,
    { text: question, nonce: `n-${++nonce}`, poll, ...extra },
    "POST",
    auth,
  );
const poll = async (
  question: string,
  options: string[],
  rules: { multiple?: boolean; anonymous?: boolean } = {},
) => {
  const made = await ask(question, { options, ...rules });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.message as Message & { poll: Poll };
};
const vote = (messageId: string, choices: number[], auth = peer.token) =>
  request(`/api/messages/${messageId}/poll/votes`, { choices }, "PUT", auth);
const close = (messageId: string, auth = owner.token) =>
  request(`/api/messages/${messageId}/poll/close`, undefined, "POST", auth);
const counts = (message: { poll?: Poll }) => message.poll!.options.map((o) => o.votes);
const history = async (auth = owner.token) =>
  (await request(`/api/channels/${channelId}/messages`, undefined, "GET", auth)).body
    .messages as Message[];

async function register(handle: string) {
  const made = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  const body = (await made.json()) as any;
  return { token: body.token as string, id: body.user.id as string };
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-polls-"));
  await start();
  owner = await register("owner");
  peer = await register("peer");
  channelId = server!.store.channels.byName("general")!.id;
});

afterEach(async () => {
  await stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("making a poll", () => {
  it("is a message whose words are the question, with its choices and no votes", async () => {
    const made = await poll("Lunch?", ["Pizza", " Tacos "], { multiple: true });
    expect(made.text).toBe("Lunch?");
    expect(made.poll).toEqual({
      options: [
        { text: "Pizza", votes: 0, voterIds: [] },
        { text: "Tacos", votes: 0, voterIds: [] },
      ],
      multiple: true,
      anonymous: false,
      voters: 0,
      closedAt: null,
    });
    // Read back the same, and an anonymous one names nobody on any choice.
    expect((await history()).at(-1)!.poll).toEqual(made.poll);
    const secret = await poll("Rate the offsite", ["Good", "Bad"], { anonymous: true });
    expect(secret.poll.options).toEqual([
      { text: "Good", votes: 0 },
      { text: "Bad", votes: 0 },
    ]);
    expect(secret.poll).toMatchObject({ multiple: false, anonymous: true });
  });

  it("cannot have its question edited, since people voted on it as it was", async () => {
    const made = await poll("Lunch?", ["Pizza", "Tacos"]);
    const edit = await request(
      `/api/messages/${made.id}`,
      { text: "Dinner?", expectedText: "Lunch?" },
      "PATCH",
    );
    expect(edit.status).toBe(409);
    expect(edit.body.error).toBe("poll_not_editable");
    expect((await history()).at(-1)!.text).toBe("Lunch?");
  });
});

describe("voting", () => {
  it("takes one choice on a single-choice poll, moves it, and takes it back", async () => {
    const made = await poll("Lunch?", ["Pizza", "Tacos", "Salad"]);
    const first = await vote(made.id, [1]);
    expect(first.status).toBe(200);
    expect(first.body.choices).toEqual([1]);
    expect(counts(first.body.message)).toEqual([0, 1, 0]);
    expect(first.body.message.poll.options[1].voterIds).toEqual([peer.id]);
    expect(first.body.message.poll.voters).toBe(1);

    expect((await vote(made.id, [0, 2])).status).toBe(400);
    expect((await vote(made.id, [3])).status).toBe(400);
    const moved = await vote(made.id, [2]);
    expect(counts(moved.body.message)).toEqual([0, 0, 1]);

    const withdrawn = await vote(made.id, []);
    expect(withdrawn.body.choices).toEqual([]);
    expect(counts(withdrawn.body.message)).toEqual([0, 0, 0]);
    expect(withdrawn.body.message.poll.voters).toBe(0);
  });

  it("tells every reader the new counts, and the voter's own devices what they chose", async () => {
    const made = await poll("Lunch?", ["Pizza", "Tacos"]);
    const ownerSees = await connect(owner.token);
    const peerSees = await connect(peer.token);
    const peerPhone = await connect(peer.token);

    await vote(made.id, [0]);
    await expect.poll(() => pollUpdates(ownerSees).length).toBe(1);
    expect(counts(pollUpdates(ownerSees)[0]!)).toEqual([1, 0]);
    await expect
      .poll(() => choicesTold(peerPhone))
      .toEqual([{ type: "poll.choices", messageId: made.id, choices: [0] }]);
    expect(choicesTold(peerSees)).toHaveLength(1);
    expect(choicesTold(ownerSees)).toEqual([]);
    // The voter's devices hear what they chose before the count that has it.
    await expect.poll(() => pollUpdates(peerPhone).length).toBe(1);
    const order = peerPhone.flatMap((f) =>
      f.type === "ephemeral" && f.event.type === "poll.choices"
        ? ["choices"]
        : f.type === "event" && f.envelope.event.type === "message.updated"
          ? ["count"]
          : [],
    );
    expect(order).toEqual(["choices", "count"]);

    // Choosing again what is chosen changes nothing, so nobody is told.
    await vote(made.id, [0]);
    await vote(made.id, [1], owner.token);
    await expect.poll(() => pollUpdates(peerSees).length).toBe(2);
    expect(pollUpdates(ownerSees)).toHaveLength(2);
    expect(choicesTold(peerSees)).toHaveLength(1);
  });
});

describe("an anonymous poll", () => {
  it("counts votes for everyone but tells only the voter what they chose", async () => {
    const made = await poll("Rate the offsite", ["Good", "Fine", "Bad"], { anonymous: true });
    const ownerSees = await connect(owner.token);
    const voted = await vote(made.id, [2]);
    expect(counts(voted.body.message)).toEqual([0, 0, 1]);
    expect(voted.body.choices).toEqual([2]);

    // Nobody, its author included, is told who chose what, now or later.
    await expect.poll(() => pollUpdates(ownerSees).length).toBe(1);
    const told = JSON.stringify(pollUpdates(ownerSees));
    expect(told).not.toContain(peer.id);
    expect(JSON.stringify(await history())).not.toContain(peer.id);
    const log = server!.store.eventsSince(0, owner.id)!;
    expect(JSON.stringify(log.filter((e) => e.event.type === "message.updated"))).not.toContain(
      peer.id,
    );

    // A device signing in learns its own account's choices, and only those.
    expect(ready(await connect(peer.token)).pollChoices).toEqual({ [made.id]: [2] });
    expect(ready(await connect(owner.token)).pollChoices).toEqual({});
  });
});

describe("closing a poll", () => {
  it("is for its author only, and makes the votes final", async () => {
    const made = await poll("Lunch?", ["Pizza", "Tacos"]);
    await vote(made.id, [0]);
    const peerSees = await connect(peer.token);

    const notTheirs = await close(made.id, peer.token);
    expect(notTheirs.status).toBe(403);

    const closed = await close(made.id);
    expect(closed.status).toBe(200);
    expect(closed.body.message.poll.closedAt).toEqual(expect.any(Number));
    expect(counts(closed.body.message)).toEqual([1, 0]);
    await expect.poll(() => pollUpdates(peerSees).length).toBe(1);
    expect(pollUpdates(peerSees)[0]!.poll!.closedAt).toBe(closed.body.message.poll.closedAt);

    const late = await vote(made.id, [1]);
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("poll_closed");
    expect((await vote(made.id, [])).status).toBe(409);

    // Closing it again changes nothing and tells nobody.
    expect((await close(made.id)).status).toBe(200);
    expect(pollUpdates(peerSees)).toHaveLength(1);
  });
});

describe("who can see and vote", () => {
  it("keeps a private conversation's poll from those outside it", async () => {
    const secret = (
      await request("/api/channels", { type: "private", name: "secret", memberIds: [peer.id] })
    ).body.channel;
    const made = (await ask("Budget?", { options: ["Up", "Down"] }, owner.token, secret.id)).body
      .message;
    const outsider = await register("outsider");
    expect((await vote(made.id, [0], outsider.token)).status).toBe(404);
    expect((await close(made.id, outsider.token)).status).toBe(404);
    expect((await vote(made.id, [0])).status).toBe(200);
  });
});

describe("deleting a poll", () => {
  it("drops its votes, the log's copies of its choices, and the voter's private choices", async () => {
    const made = await poll("Rate the offsite", ["Good", "Bad"], { anonymous: true });
    await vote(made.id, [0]);
    expect((await request(`/api/messages/${made.id}`, undefined, "DELETE")).status).toBe(200);

    expect((await vote(made.id, [1])).status).toBe(404);
    // Its rows go, not only its message.
    expect(server!.store.polls.rules(made.id)).toBeNull();
    expect(server!.store.polls.choices(made.id, peer.id)).toEqual([]);
    const log = server!.store.eventsSince(0, owner.id)!;
    const copies = log.flatMap((e) =>
      (e.event.type === "message.created" || e.event.type === "message.updated") &&
      e.event.message.id === made.id
        ? [e.event.message]
        : [],
    );
    expect(copies.length).toBeGreaterThan(1);
    for (const copy of copies) {
      expect(copy.poll).toBeUndefined();
      expect(copy.text).toBe("");
    }
    expect(ready(await connect(peer.token)).pollChoices).toEqual({});
  });
});

describe("the /poll command", () => {
  it("is listed and reserved, and refused when sent to the server", async () => {
    const listed = (await request("/api/commands", undefined, "GET")).body.commands;
    expect(listed).toContainEqual(expect.objectContaining({ command: "poll", builtin: true }));
    const sent = await request(`/api/channels/${channelId}/commands`, { text: "/poll Lunch?" });
    expect(sent.status).toBe(400);
    expect(sent.body.error).toBe("in_app_command");
    expect((await history()).some((m) => m.text.includes("Lunch?"))).toBe(false);
  });
});
