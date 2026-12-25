import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { startServer, type Account } from "./harness.js";

/**
 * Pins are the channel's, so changing them is taking part: an archived
 * channel keeps the pins and reactions it had, someone timed out changes no
 * pins (K24), and an announcement channel's pins are for those who post in
 * its timeline (K23).
 */
let server: WorkspaceServer;
let base: string;
let maya: Account; // the owner
let sam: Account; // a member

beforeEach(async () => {
  ({ server, base } = await startServer({ dataDir: ":memory:" }));
  maya = await harness.register(base, "maya");
  sam = await harness.register(base, "sam");
});

afterEach(async () => {
  await server.stop();
});

const call = (path: string, token: string, method: string, body?: unknown) =>
  harness.request(base, path, { body, method, token });
const pin = (who: Account, messageId: string) =>
  call(`/api/messages/${messageId}/pin`, who.token, "PUT");
const unpin = (who: Account, messageId: string) =>
  call(`/api/messages/${messageId}/pin`, who.token, "DELETE");
const react = (who: Account, messageId: string, method = "PUT") =>
  call(`/api/messages/${messageId}/reactions/${encodeURIComponent("👍")}`, who.token, method);
const pinned = (channelId: string) =>
  server.store.saved.listPins(channelId, 50, undefined).messages.map((m) => m.id);

async function room(name: string): Promise<string> {
  const made = await call("/api/channels", maya.token, "POST", { type: "public", name });
  expect(made.status).toBe(201);
  // Sam joins, so the channel is theirs to read and post in.
  expect((await call(`/api/channels/${made.body.channel.id}/join`, sam.token, "POST")).status).toBe(
    200,
  );
  return made.body.channel.id as string;
}

async function post(who: Account, channelId: string, text: string): Promise<string> {
  const made = await call(`/api/channels/${channelId}/messages`, who.token, "POST", { text });
  expect(made.status).toBe(201);
  return made.body.message.id as string;
}

describe("pins", () => {
  it("are not changed by someone timed out", async () => {
    const channelId = await room("team");
    const news = await post(maya, channelId, "news");
    const other = await post(maya, channelId, "more news");
    expect((await pin(maya, news)).status).toBe(200);
    expect(
      (await call(`/api/admin/users/${sam.id}/timeout`, maya.token, "PUT", { seconds: 3600 }))
        .status,
    ).toBe(200);

    expect((await unpin(sam, news)).body).toMatchObject({
      error: "timed_out",
      message: "You're timed out, so you can't change pins until it ends. You can still read.",
    });
    expect((await pin(sam, other)).body.error).toBe("timed_out");
    expect(pinned(channelId)).toEqual([news]);
  });

  it("stay as they were in an archived channel, and so do reactions", async () => {
    const channelId = await room("old");
    const kept = await post(maya, channelId, "kept");
    const loose = await post(maya, channelId, "loose");
    expect((await pin(maya, kept)).status).toBe(200);
    expect((await react(sam, kept)).status).toBe(200);
    expect(
      (await call(`/api/channels/${channelId}`, maya.token, "PATCH", { archived: true })).status,
    ).toBe(200);

    for (const answer of [
      await unpin(maya, kept),
      await pin(maya, loose),
      await react(sam, loose),
      await react(sam, kept, "DELETE"),
    ])
      expect(answer).toMatchObject({ status: 400, body: { error: "channel_archived" } });
    expect(pinned(channelId)).toEqual([kept]);
    expect(server.store.messages.get(kept)!.reactions).toHaveLength(1);
  });

  it("in an announcement channel are for those who post in its timeline", async () => {
    const channelId = await room("announcements");
    const news = await post(maya, channelId, "news");
    expect(
      (await call(`/api/channels/${channelId}`, maya.token, "PATCH", { whoCanPost: "managers" }))
        .status,
    ).toBe(200);

    expect(await pin(sam, news)).toMatchObject({
      status: 403,
      body: {
        error: "posting_restricted",
        message: "Only channel managers and admins change pins here.",
      },
    });
    expect((await pin(maya, news)).status).toBe(200);
    expect((await unpin(sam, news)).body.error).toBe("posting_restricted");
    expect(pinned(channelId)).toEqual([news]);
    // Everyone still reacts there.
    expect((await react(sam, news)).status).toBe(200);
  });

  it("are still anyone's to change in an ordinary channel", async () => {
    const channelId = await room("open");
    const note = await post(maya, channelId, "note");
    expect((await pin(sam, note)).status).toBe(200);
    expect((await unpin(sam, note)).status).toBe(200);
    expect(pinned(channelId)).toEqual([]);
  });
});
