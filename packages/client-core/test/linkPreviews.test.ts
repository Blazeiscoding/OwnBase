import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { Message } from "@ownbase/protocol";
import { Api, WorkspaceClient, previewImageKey, type WorkspaceState } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Link previews on the client (E2): a message's previews arrive after it,
 * without counting as an edit; the setting follows the server; the sender's
 * removal shows at once and comes back if refused; and a preview's picture
 * is held like a file and let go with its message.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let aliceToken: string;
let bobToken: string;

const PICTURE = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  Buffer.from("IHDR", "ascii"),
  Buffer.from([0, 0, 4, 0xb0, 0, 0, 2, 0x76]),
  Buffer.alloc(40, 7),
]);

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

async function online(token = aliceToken) {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  const general = Object.values(client.state.channels).find((c) => c.name === "general")!;
  await client.history.loadTimeline(general.id);
  return { client, general };
}

const held = (client: WorkspaceClient, channelId: string, id: string): Message | undefined =>
  timelineMessages(client.state, channelId).find((m) => m.id === id);

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-previews-"));
  server = await createWorkspaceServer({
    dataDir,
    port: 0,
    mdns: false,
    rateLimits: false,
    fetchLinkPreview: async (url) => {
      // One page answers late, so what happens before it arrives can be seen.
      if (url.endsWith("/slow")) await new Promise((done) => setTimeout(done, 300));
      return url.startsWith("https://news.example/")
        ? {
            url,
            title: `Story at ${new URL(url).pathname}`,
            description: "",
            siteName: "Example News",
            image: { bytes: PICTURE, type: "image/png", width: 1200, height: 630 },
          }
        : null;
    },
  });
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

describe("link previews on the client", () => {
  it("arrive after the message as no edit, and follow the workspace's setting", async () => {
    const { client, general } = await online();
    expect(client.state.linkPreviews).toBe(true);
    const bob = new Api(base, bobToken);
    const { message } = await bob.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "https://news.example/one/slow",
      },
    });
    const before = await until(client, () => !!held(client, general.id, message.id), "the message");
    const changedBefore = before.changedContent[general.id];

    const after = await until(
      client,
      () => (held(client, general.id, message.id)?.previews?.length ?? 0) === 1,
      "its preview",
    );
    expect(held(client, general.id, message.id)!.previews![0]).toMatchObject({
      url: "https://news.example/one/slow",
      title: "Story at /one/slow",
      image: { width: 1200, height: 630 },
    });
    // Not an edit: Activity and the header have nothing new to load.
    expect(after.changedContent[general.id]).toBe(changedBefore);

    // Alice is the workspace's owner: the first to register.
    expect(await client.settings.setLinkPreviews(false)).toBeNull();
    expect(client.state.linkPreviews).toBe(false);
    const other = await online(bobToken);
    await until(other.client, (s) => s.linkPreviews === false, "the setting reaching Bob");
    await client.settings.setLinkPreviews(true);
    await until(other.client, (s) => s.linkPreviews === true, "the setting back on");
  });

  it("go at once when their sender removes one, and come back if the server refuses", async () => {
    const { client, general } = await online();
    const { message } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "https://news.example/two",
      },
    });
    const state = await until(
      client,
      () => (held(client, general.id, message.id)?.previews?.length ?? 0) === 1,
      "its preview",
    );
    const shown = timelineMessages(state, general.id).find((m) => m.id === message.id)!;
    const preview = shown.previews![0]!;

    const refusal = spyOnEndpoint(client.api, endpoints.removeLinkPreview).mockRejectedValueOnce(
      new Error("offline"),
    );
    const refused = client.messages.removeLinkPreview(shown, preview.id);
    expect(held(client, general.id, message.id)!.previews).toEqual([]);
    expect(await refused).toMatchObject({ code: "network_error", message: "offline" });
    expect(held(client, general.id, message.id)!.previews).toEqual([preview]);
    refusal.mockRestore();

    expect(
      await client.messages.removeLinkPreview(held(client, general.id, message.id)!, preview.id),
    ).toBeNull();
    // The server's own word, which may already be here, leaves it out.
    expect(held(client, general.id, message.id)!.previews ?? []).toEqual([]);
  });

  it("hold a preview's picture like a file, and let it go with its message", async () => {
    const { client, general } = await online();
    const { message } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: {
        text: "https://news.example/three",
      },
    });
    await until(
      client,
      () => (held(client, general.id, message.id)?.previews?.length ?? 0) === 1,
      "its preview",
    );
    const preview = held(client, general.id, message.id)!.previews![0]!;
    const fetchImage = spyOnEndpoint(client.api, endpoints.previewImage);
    const key = previewImageKey(preview.id);
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    onTestFinished(() => {
      created.mockRestore();
      revoked.mockRestore();
    });

    client.files.retain(key);
    expect(await client.files.get(key)).toBe("blob:preview");
    expect(fetchImage).toHaveBeenCalledWith(
      { params: { id: preview.id } },
      { signal: expect.any(AbortSignal) },
    );
    const blob = created.mock.calls[0]![0] as Blob;
    expect(Buffer.from(await blob.arrayBuffer())).toEqual(PICTURE);

    // Another message going leaves it be: it is known to be this one's.
    const { message: other } = await client.api.call(endpoints.sendMessage, {
      params: { id: general.id },
      body: { text: "Unrelated" },
    });
    await until(client, () => !!held(client, general.id, other.id), "the other message");
    await client.api.call(endpoints.deleteMessage, { params: { id: other.id } });
    await until(client, () => !held(client, general.id, other.id), "the other deletion");
    expect(client.files.peek(key)).toBe("blob:preview");

    const gone = new Promise<string>((resolve) => client.files.onInvalidate(resolve));
    await client.api.call(endpoints.deleteMessage, { params: { id: message.id } });
    expect(await gone).toBe(key);
    expect(client.files.peek(key)).toBeUndefined();
    client.files.release(key);
  });
});
