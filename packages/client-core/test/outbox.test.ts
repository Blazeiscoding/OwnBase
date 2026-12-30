import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError, WorkspaceClient } from "../src/index.js";
import type { WorkspaceState } from "../src/index.js";
import { LOCAL_WORK } from "../src/localWork.js";
import { network } from "./network.js";
import { pastSpies, spyOnEndpoint } from "./endpointSpy.js";

const net = network();

/**
 * A send that does not go through stays in the outbox with its words and
 * files, says why in words the author can act on, and sends once on retry.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let token: string;
let general: string;

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
  timeoutMs = 5000,
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, timeoutMs);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

async function online() {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  return client;
}

const failed = (s: WorkspaceState) => s.pending.find((p) => p.failed);

const notes = () => new File(["hello"], "notes.txt", { type: "text/plain" });

/** Api.uploadFile uses the browser's XHR; Node posts to the same route. */
const uploadByFetch: Api["uploadFile"] = async (channelId, file, name) => {
  const form = new FormData();
  form.append("file", file, name);
  const response = await fetch(`${base}/api/channels/${channelId}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return (await response.json()) as Awaited<ReturnType<Api["uploadFile"]>>;
};

/** The names of the files of each message posted with these words. */
const filesSentWith = (text: string) =>
  server.store.messages
    .list({ channelId: general, limit: 50 })
    .filter((m) => m.text === text)
    .map((m) => m.files.map((f) => f.name));

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-outbox-"));
  server = await createWorkspaceServer({
    dataDir,
    port: 0,
    mdns: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  token = (
    await new Api(base).call(endpoints.register, {
      body: { handle: "sam", displayName: "Sam", password: "password123" },
    })
  ).token;
  general = server.store.channels.byName("general")!.id;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("a send that does not go through", () => {
  it("keeps the words and files, and says the workspace is full", async () => {
    const client = await online();
    // Uploads go through XMLHttpRequest for its progress events, which Node
    // lacks, so the upload is refused here as the server refuses one past its cap.
    const upload = vi
      .spyOn(client.api, "uploadFile")
      .mockRejectedValue(new ApiError(507, "storage_quota_exceeded"));
    const file = new File([new Uint8Array(200).fill(1)], "too-big.bin", {
      type: "application/octet-stream",
    });
    client.send(general, "The spreadsheet", { files: [file] });

    const state = await until(client, (s) => !!failed(s), "the refusal");
    expect(failed(state)).toMatchObject({
      text: "The spreadsheet",
      failureReason:
        "The workspace has no room left for files. Ask whoever hosts it to free space or raise the limit, then press Retry.",
      attachments: [{ name: "too-big.bin", size: 200 }],
      uploadProgress: null,
    });
    expect(upload).toHaveBeenCalledOnce();
    expect(server.store.messages.list({ channelId: general, limit: 10 })).toHaveLength(0);

    // The file is still there to try again with.
    upload.mockClear();
    client.retrySend(failed(state)!.nonce);
    await until(client, (s) => !!failed(s), "the second refusal");
    expect(upload.mock.calls[0]![1]).toBe(file);
  });

  it("sends exactly once when retried after what stopped it is cleared", async () => {
    const client = await online();
    server.store.channels.update(general, { archived: true });
    onTestFinished(() => void server.store.channels.update(general, { archived: false }));
    client.send(general, "Once the room reopens");

    const state = await until(client, (s) => !!failed(s), "the refusal");
    const entry = failed(state)!;
    expect(entry.failureReason).toBe("This conversation is archived.");
    expect(entry.text).toBe("Once the room reopens");

    server.store.channels.update(general, { archived: false });
    client.retrySend(entry.nonce);
    await until(client, (s) => s.pending.length === 0, "the retry");
    expect(
      server.store.messages
        .list({ channelId: general, limit: 10 })
        .filter((m) => m.text === "Once the room reopens"),
    ).toHaveLength(1);
    // A second retry of something already sent does nothing.
    client.retrySend(entry.nonce);
    expect(client.state.pending).toHaveLength(0);
  });

  it("promises to send a lost file again by itself only while offline", async () => {
    const client = await online();
    const lost = async (error: ApiError) => {
      vi.spyOn(client.api, "uploadFile").mockRejectedValueOnce(error);
      client.send(general, "With a file", { files: [notes()] });
      const { nonce, refused, failureReason } = failed(
        await until(client, (s) => !!failed(s), "the lost upload"),
      )!;
      client.discardSend(nonce);
      expect(refused).toBe(false);
      return failureReason;
    };
    const pressRetry = "This did not go through. Press Retry to send it again.";
    expect(await lost(new ApiError(0, "network_error"))).toBe(pressRetry);
    // The server stopped waiting for the rest of it.
    expect(await lost(new ApiError(408, "http_error"))).toBe(pressRetry);

    net.drop(token);
    await until(client, (s) => s.status === "reconnecting", "the drop");
    expect(await lost(new ApiError(0, "network_error"))).toBe(
      "Could not reach the workspace. It is sent again once you're back online.",
    );
  });

  it("does not upload a file again by itself when it was too slow, only on Retry", async () => {
    const client = await online();
    const upload = vi
      .spyOn(client.api, "uploadFile")
      .mockRejectedValueOnce(new ApiError(0, "upload_timeout"));
    client.send(general, "The recording", { files: [notes()] });
    const tooSlow = failed(await until(client, (s) => !!failed(s), "the time limit"))!;
    expect(tooSlow).toMatchObject({
      refused: true,
      failureReason:
        "This upload took longer than 5 minutes, which is the limit. Send a smaller file, or press Retry on a faster connection.",
    });
    // The file is in this window only, so nothing kept for later asks for a Retry.
    expect(client[LOCAL_WORK].outboxSnapshot()[0]!.refusal).toBeUndefined();

    net.drop(token);
    await until(client, (s) => s.status === "reconnecting", "the drop");
    net.networkBack();
    await until(client, (s) => s.status === "online", "the connection", 10_000);
    // A send that goes again does so as the connection comes back, before this one.
    client.send(general, "Said after");
    await until(client, (s) => s.pending.length === 1, "the message after it");
    expect(upload).toHaveBeenCalledOnce();
    expect(client.state.pending[0]).toMatchObject({ nonce: tooSlow.nonce, refused: true });

    upload.mockImplementation(uploadByFetch);
    client.retrySend(tooSlow.nonce);
    await until(client, (s) => s.pending.length === 0, "the retry");
    expect(filesSentWith("The recording")).toEqual([["notes.txt"]]);
  });

  it("uploads files the server cleared once more by itself, and only once", async () => {
    const client = await online();
    const upload = vi.spyOn(client.api, "uploadFile").mockImplementation(uploadByFetch);
    const send = spyOnEndpoint(client.api, endpoints.sendMessage);
    const real = pastSpies(client.api, endpoints.sendMessage);
    const lose = () => send.mockRejectedValueOnce(new TypeError("fetch failed"));
    const clear = async () => {
      vi.setSystemTime(Date.now() + 25 * 3_600_000);
      expect(server.expireAbandonedUploads()).toBe(1);
      vi.useRealTimers();
    };
    onTestFinished(() => void vi.useRealTimers());

    // The file arrives, the message does not, and a day passes before Retry.
    lose();
    client.send(general, "Yesterday's notes", { files: [notes()] });
    const { nonce } = failed(await until(client, (s) => !!failed(s), "the lost send"))!;
    await clear();
    client.retrySend(nonce);
    await until(client, (s) => s.pending.length === 0, "the retry");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(filesSentWith("Yesterday's notes")).toEqual([["notes.txt"]]);

    // One whose files go missing every time stops and says so.
    upload.mockClear();
    lose();
    client.send(general, "Never there", { files: [notes()] });
    const again = failed(await until(client, (s) => !!failed(s), "the lost send"))!;
    send.mockImplementation(async (input) =>
      input.body.text === "Never there"
        ? Promise.reject(new ApiError(400, "invalid_attachments"))
        : real(input),
    );
    client.retrySend(again.nonce);
    await until(client, (s) => !!s.pending[0]?.refused, "the refusal");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(client.state.pending[0]!.failureReason).toBe(
      "The attached files are no longer on the workspace. Press Retry to upload them again.",
    );
    expect(filesSentWith("Never there")).toEqual([]);
  });

  it("sends what came too fast again by itself, once the wait is over", async () => {
    const client = await online();
    spyOnEndpoint(client.api, endpoints.sendMessage).mockRejectedValueOnce(
      new ApiError(429, "too_many_requests", undefined, 300),
    );
    client.send(general, "One of many");
    const state = await until(client, (s) => !!failed(s), "the rate limit");
    expect(failed(state)).toMatchObject({
      refused: false,
      failureReason: "Too much sent at once. It is sent again in a moment.",
    });
    await until(client, (s) => s.pending.length === 0, "the send going again");
    expect(
      server.store.messages
        .list({ channelId: general, limit: 10 })
        .filter((m) => m.text === "One of many"),
    ).toHaveLength(1);
  });

  it("sends what was lost on the way once the connection is back, but not what was refused", async () => {
    const client = await online();
    const send = spyOnEndpoint(client.api, endpoints.sendMessage);
    // The first try never reaches the server; later ones do.
    send.mockRejectedValueOnce(new TypeError("fetch failed"));
    client.send(general, "Sent from a tunnel");
    await until(client, (s) => !!failed(s), "the lost send");

    // The socket drops and comes back, as on leaving the tunnel.
    net.drop(token);
    await until(client, (s) => s.status === "reconnecting", "the drop");
    net.networkBack();
    await until(client, (s) => s.pending.length === 0, "the send going again", 10_000);
    expect(
      server.store.messages
        .list({ channelId: general, limit: 10 })
        .filter((m) => m.text === "Sent from a tunnel"),
    ).toHaveLength(1);
  });

  it("does not send a lost message again because someone looks at the app", async () => {
    const client = await online();
    const send = spyOnEndpoint(client.api, endpoints.sendMessage);
    send.mockRejectedValueOnce(new TypeError("fetch failed"));
    client.send(general, "Lost once");
    await until(client, (s) => !!failed(s), "the lost send");

    // The connection answers, so there is nothing to catch up on.
    vi.setSystemTime(Date.now() + 5000);
    onTestFinished(() => void vi.useRealTimers());
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => net.heard(token).some((frame) => frame.type === "pong")).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    client.discardSend(failed(client.state)!.nonce);
  });
});

describe("sends lost on the way and sent again", () => {
  /** What reached `channelId`, oldest first, of the words in `texts`. */
  const posted = (channelId: string, texts: string[]) =>
    server.store.messages
      .list({ channelId, limit: 50 })
      .filter((m) => texts.includes(m.text))
      .sort((a, b) => a.seq - b.seq)
      .map((m) => m.text);

  /** The connection drops and comes back, now able to reach the workspace. */
  async function backOnline(client: WorkspaceClient, reachable: () => void) {
    net.drop(token);
    await until(client, (s) => s.status === "reconnecting", "the drop");
    reachable();
    net.networkBack();
  }

  it("go out in the order they were written, one at a time", async () => {
    const client = await online();
    const real = pastSpies(client.api, endpoints.sendMessage);
    let offline = true;
    let inFlight = 0;
    let mostInFlight = 0;
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementation(async (input) => {
      const { body } = input;
      if (offline) throw new ApiError(0, "network_error");
      inFlight++;
      mostInFlight = Math.max(mostInFlight, inFlight);
      // The first one's request is slower on the wire, as on a flaky link.
      if (body.text === "one") await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        return await real(input);
      } finally {
        inFlight--;
      }
    });
    for (const text of ["one", "two", "three"]) client.send(general, text);
    await until(client, (s) => s.pending.filter((p) => p.failed).length === 3, "the lost sends");

    await backOnline(client, () => (offline = false));
    await until(client, (s) => s.pending.length === 0, "the sends going again", 10_000);
    expect(posted(general, ["one", "two", "three"])).toEqual(["one", "two", "three"]);
    expect(mostInFlight).toBe(1);
  });

  it("wait behind one turned away for coming too fast, and keep their order", async () => {
    const client = await online();
    const real = pastSpies(client.api, endpoints.sendMessage);
    let offline = true;
    let turnedAway = false;
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementation(async (input) => {
      const { body } = input;
      if (offline) throw new ApiError(0, "network_error");
      if (body.text === "uno" && !turnedAway) {
        turnedAway = true;
        throw new ApiError(429, "too_many_requests", undefined, 300);
      }
      return real(input);
    });
    for (const text of ["uno", "dos", "tres"]) client.send(general, text);
    await until(client, (s) => s.pending.filter((p) => p.failed).length === 3, "the lost sends");

    await backOnline(client, () => (offline = false));
    await until(client, (s) => s.pending.length === 0, "the sends going again", 10_000);
    expect(turnedAway).toBe(true);
    expect(posted(general, ["uno", "dos", "tres"])).toEqual(["uno", "dos", "tres"]);
  });

  it("do not wait behind one the server refuses", async () => {
    const client = await online();
    const real = pastSpies(client.api, endpoints.sendMessage);
    let offline = true;
    spyOnEndpoint(client.api, endpoints.sendMessage).mockImplementation(async (input) => {
      const { body } = input;
      if (offline) throw new ApiError(0, "network_error");
      if (body.text === "first") throw new ApiError(403, "posting_restricted");
      return real(input);
    });
    for (const text of ["first", "second", "third"]) client.send(general, text);
    await until(client, (s) => s.pending.filter((p) => p.failed).length === 3, "the lost sends");

    await backOnline(client, () => (offline = false));
    const state = await until(
      client,
      (s) => s.pending.length === 1 && s.pending[0]!.refused === true,
      "the sends going again",
      10_000,
    );
    expect(state.pending[0]).toMatchObject({ text: "first", failed: true, refused: true });
    expect(posted(general, ["first", "second", "third"])).toEqual(["second", "third"]);
  });
});
