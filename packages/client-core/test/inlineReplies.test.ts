import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient, quoteOf, type WorkspaceState } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";

/**
 * Inline replies on the client: a send carries what it answers, and replies
 * already held follow the original when it is edited or deleted, live or
 * caught up on after being away.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let aliceToken: string;
let bobToken: string;

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, 5000);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

async function online(token: string) {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
  await client.history.loadTimeline(general.id);
  return { client, general };
}

const held = (client: WorkspaceClient, channelId: string, id: string) =>
  timelineMessages(client.state, channelId).find((m) => m.id === id);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-replies-"));
  server = await createWorkspaceServer({ dataDir, port: 0, mdns: false, rateLimits: false });
  base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  aliceToken = (
    await api.call(endpoints.register, {
      body: { handle: "alice", displayName: "Alice", password: "password123" },
    })
  ).token;
  bobToken = (
    await api.call(endpoints.register, {
      body: { handle: "bob", displayName: "Bob", password: "password123" },
    })
  ).token;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("inline replies on the client", () => {
  it("sends what a message answers, and shows it while sending", async () => {
    const { client, general } = await online(aliceToken);
    const { message: original } = await new Api(base, bobToken).call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "Pizza or tacos?",
      },
    });
    await until(client, () => !!held(client, general.id, original.id), "original");

    client.send(general.id, "Tacos", { replyTo: quoteOf(original, true) });
    expect(client.state.pending[0]!.replyTo).toMatchObject({ id: original.id, ping: true });
    const sent = await until(
      client,
      (s) =>
        s.pending.length === 0 && !!timelineMessages(s, general.id).some((m) => m.text === "Tacos"),
      "delivery",
    );
    const reply = timelineMessages(sent, general.id).find((m) => m.text === "Tacos")!;
    expect(reply.replyTo).toMatchObject({ id: original.id, text: "Pizza or tacos?", ping: true });
  });

  it("shows an edit or deletion of what replies answer, as it happens", async () => {
    const { client, general } = await online(aliceToken);
    const bob = new Api(base, bobToken);
    const { message: original } = await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "Meeting at 3" },
    });
    const { message: reply } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "See you",
        replyToId: original.id,
      },
    });
    await until(client, () => !!held(client, general.id, reply.id), "reply");

    await bob.call(endpoints.editMessage, {
      params: { id: original.id },
      body: { text: "Meeting at 4", expectedText: original.text },
    });
    await until(
      client,
      () => held(client, general.id, reply.id)?.replyTo?.text === "Meeting at 4",
      "edit",
    );
    await bob.call(endpoints.deleteMessage, { params: { id: original.id } });
    const after = await until(
      client,
      () => held(client, general.id, reply.id)?.replyTo?.deleted === true,
      "deletion",
    );
    expect(timelineMessages(after, general.id).find((m) => m.id === reply.id)!.replyTo).toEqual({
      id: original.id,
      userId: "",
      text: "",
      fileCount: 0,
      deleted: true,
      ping: true,
    });
  });

  it("catches up on an edit and a deletion made while it was away", async () => {
    const first = await online(aliceToken);
    const bob = new Api(base, bobToken);
    const general = first.general;
    const { message: edited } = await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "Draft one" },
    });
    const { message: deleted } = await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "Oops" },
    });
    const { message: toEdited } = await first.client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "Re draft",
        replyToId: edited.id,
      },
    });
    const { message: toDeleted } = await first.client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "Re oops",
        replyToId: deleted.id,
      },
    });
    await until(first.client, () => !!held(first.client, general.id, toDeleted.id), "replies");
    const seqBefore = first.client.state.lastSeq;
    const { messages, messageSeqs, timelines } = first.client.state;
    first.client.destroy();

    await bob.call(endpoints.editMessage, {
      params: { id: edited.id },
      body: { text: "Draft two", expectedText: edited.text },
    });
    await bob.call(endpoints.deleteMessage, { params: { id: deleted.id } });

    // Back with what it held, resuming from where it left off.
    const again = new WorkspaceClient(base, aliceToken);
    onTestFinished(() => again.destroy());
    again.store.setState({
      lastSeq: seqBefore,
      channels: first.client.state.channels,
      messages,
      messageSeqs,
      timelines: { [general.id]: timelines[general.id]! },
    });
    again.connect();
    await until(
      again,
      () =>
        held(again, general.id, toEdited.id)?.replyTo?.text === "Draft two" &&
        held(again, general.id, toDeleted.id)?.replyTo?.deleted === true,
      "replay",
    );
  });
});
