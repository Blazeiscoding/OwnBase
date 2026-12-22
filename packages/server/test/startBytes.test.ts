import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerToClient } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import {
  closeSockets,
  connect,
  register,
  removeDir,
  request,
  startServer,
  tempDir,
  type Account,
} from "./harness.js";

/**
 * How many bytes a client is sent to start, on a workspace of a fixed size:
 * every connect downloads the snapshot, and every reconnect the events it
 * missed. The sizes are the JSON's, before compression, so no timing or runner
 * changes them. Each budget is about a tenth above what it measured on
 * 2026-12-22.
 *
 * Over one? A field every person, channel or event now carries is the usual
 * reason. Send it only where it differs from its default, or when it is asked
 * for. If it has to be there, raise the budget and say why in the pull request.
 */
const PEOPLE = 200;
const CHANNELS = 50;
const MESSAGES = 200;

/** 71.4 kB: about 235 bytes a person and 430 a channel the reader is in. */
const SNAPSHOT_BYTES = 78_000;
/** 452 bytes for a short message. A replay stops at 1 MB (gateway.ts), about 2,300 of them. */
const EVENT_BYTES = 500;

let server: WorkspaceServer;
let directory: string;
let base: string;
let owner: Account;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  directory = tempDir("start-bytes");
  ({ server, base } = await startServer({ dataDir: directory }));
  owner = await register(base, "owner");
  for (let i = 100; i < 100 + PEOPLE; i++)
    server.store.people.create({
      handle: `person${i}`,
      displayName: `Person number ${i}`,
      passwordHash: "test-hash-not-a-credential",
      salt: "test-salt",
      role: "member",
    });
  for (let i = 100; i < 100 + CHANNELS; i++)
    server.store.channels.create({
      type: "public",
      name: `channel-${i}`,
      topic: "What this channel is for",
      creatorId: owner.id,
      memberIds: [owner.id],
    });
});

afterEach(async () => {
  closeSockets(sockets);
  await server.stop();
  removeDir(directory);
});

const bytes = (frame: ServerToClient) => Buffer.byteLength(JSON.stringify(frame));

describe("what a client downloads to start", () => {
  it("stays within its budget, for the snapshot and for each event missed", async () => {
    const first = (await connect(base, owner.token, sockets)).find((f) => f.type === "ready")!;
    const general = server.store.channels.byName("general")!;
    for (let i = 0; i < MESSAGES; i++) {
      const sent = await request(base, `/api/channels/${general.id}/messages`, {
        token: owner.token,
        body: { text: `Message number ${100 + i}, about as long as a short line in a chat` },
      });
      expect(sent.status).toBe(201);
    }

    const frames = await connect(base, owner.token, sockets, first.seq);
    await expect.poll(() => frames.some((f) => f.type === "synced")).toBe(true);
    const replayed = frames.filter((f) => f.type === "event");
    expect(replayed).toHaveLength(MESSAGES);

    expect(bytes(first)).toBeLessThan(SNAPSHOT_BYTES);
    const total = replayed.reduce((sum, frame) => sum + bytes(frame), 0);
    expect(total / MESSAGES).toBeLessThan(EVENT_BYTES);
  });
});
