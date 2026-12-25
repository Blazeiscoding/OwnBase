import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "@ownbase/protocol";
import type { Limits } from "../src/limits.js";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { startServer, type Account } from "./harness.js";

/**
 * Editing is writing (K23, K24): an edit meets the rules a new message from
 * its author would meet now, stops where the conversation is archived, and
 * spends the same post budget.
 */
let server: WorkspaceServer | undefined;
let base: string;
let maya: Account; // the owner
let sam: Account; // a member

async function start(rateLimits: Partial<Limits> | false = false) {
  ({ server, base } = await startServer({ dataDir: ":memory:", rateLimits }));
  maya = await harness.register(base, "maya");
  sam = await harness.register(base, "sam");
}

afterEach(async () => {
  await server?.stop();
  server = undefined;
});

const call = (path: string, token: string, method: string, body?: unknown) =>
  harness.request(base, path, { body, method, token });
const general = () => server!.store.channels.byName("general")!.id;

async function post(who: Account, channelId: string, text: string): Promise<Message> {
  const made = await call(`/api/channels/${channelId}/messages`, who.token, "POST", { text });
  expect(made.status).toBe(201);
  return made.body.message as Message;
}

const edit = (who: Account, message: Message, text: string) =>
  call(`/api/messages/${message.id}`, who.token, "PATCH", { text, expectedText: message.text });

describe("an edit", () => {
  it("is refused while its author is timed out, except to owners and admins", async () => {
    await start();
    const said = await post(sam, general(), "hello");
    const dm = (
      await call("/api/channels", sam.token, "POST", { type: "dm", memberIds: [maya.id] })
    ).body.channel.id as string;
    const toMaya = await post(sam, dm, "hi");
    const given = await call(`/api/admin/users/${sam.id}/timeout`, maya.token, "PUT", {
      seconds: 3600,
    });
    expect(given.status).toBe(200);

    expect((await edit(sam, said, "@channel spam")).body).toMatchObject({ error: "timed_out" });
    expect(server!.store.messages.get(said.id)!.text).toBe("hello");
    // They can still ask the owner about it, and fix what they wrote there.
    expect((await edit(sam, toMaya, "hi, why?")).status).toBe(200);
  });

  it("is refused in an archived channel", async () => {
    await start();
    const made = await call("/api/channels", maya.token, "POST", { type: "public", name: "old" });
    const channelId = made.body.channel.id as string;
    const said = await post(maya, channelId, "before");
    expect(
      (await call(`/api/channels/${channelId}`, maya.token, "PATCH", { archived: true })).status,
    ).toBe(200);
    expect(await edit(maya, said, "after")).toMatchObject({
      status: 400,
      body: { error: "channel_archived" },
    });
    expect(server!.store.messages.get(said.id)!.text).toBe("before");
  });

  it("in an announcement channel's timeline is its managers', though thread replies stay open", async () => {
    await start();
    const made = await call("/api/channels", maya.token, "POST", {
      type: "public",
      name: "announcements",
    });
    const channelId = made.body.channel.id as string;
    const early = await post(sam, channelId, "posted while everyone could");
    const root = await post(maya, channelId, "news");
    const reply = (
      await call(`/api/channels/${channelId}/messages`, sam.token, "POST", {
        text: "thanks",
        threadRootId: root.id,
      })
    ).body.message as Message;
    expect(
      (await call(`/api/channels/${channelId}`, maya.token, "PATCH", { whoCanPost: "managers" }))
        .status,
    ).toBe(200);

    expect(await edit(sam, early, "rewritten")).toMatchObject({
      status: 403,
      body: { error: "posting_restricted" },
    });
    expect((await edit(sam, reply, "thanks!")).status).toBe(200);
    expect((await edit(maya, root, "news, fixed")).status).toBe(200);
  });

  it("does not wait for slowmode", async () => {
    await start();
    expect(
      (await call(`/api/channels/${general()}`, maya.token, "PATCH", { slowmodeSeconds: 30 }))
        .status,
    ).toBe(200);
    const said = await post(sam, general(), "teh");
    expect((await edit(sam, said, "the")).status).toBe(200);
  });

  it("spends the author's post budget", async () => {
    await start({ post: { burst: 3, perMinute: 1 } });
    const said = await post(sam, general(), "v0");
    let text = said.text;
    const answers: number[] = [];
    for (let i = 1; i <= 4; i++) {
      const answer = await edit(sam, { ...said, text }, `v${i}`);
      answers.push(answer.status);
      if (answer.status === 200) text = `v${i}`;
    }
    // One post and two edits use the burst of three; the rest wait.
    expect(answers).toEqual([200, 200, 429, 429]);
    expect(server!.store.messages.get(said.id)!.text).toBe("v2");
    // Someone else's budget is their own.
    expect((await edit(maya, await post(maya, general(), "a"), "b")).status).toBe(200);
  });
});
