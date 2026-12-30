import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints, type User } from "@ownbase/protocol";
import { earlyUploadsOf } from "../src/earlyUploads.js";
import { ApiError, ScheduledSends, WorkspaceClient } from "../src/index.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Files are uploaded from the moment they are attached. Whatever becomes of
 * the message, each file goes once, in its place, and nothing nobody sent
 * holds up what somebody did.
 */
const sam: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

/** One upload the client asked for, answered by the test. */
interface Going {
  name: string;
  channelId: string;
  stopped: boolean;
  progress: (fraction: number) => void;
  arrive: () => Promise<void>;
  fail: (error: ApiError) => Promise<void>;
}

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Long enough for an upload that should not begin to have begun. */
// oxlint-disable-next-line ownbase/no-real-sleep -- nothing happening is what these tests wait for.
const rest = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A signed-in client that never connects, whose uploads wait for the test. */
function setup() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({ self: sam, users: { U_SAM: sam }, status: "online" });
  const uploads: Going[] = [];
  vi.spyOn(client.api, "uploadFile").mockImplementation((channelId, _file, name, opts = {}) => {
    let resolve!: (answer: never) => void;
    let reject!: (error: ApiError) => void;
    const promise = new Promise<never>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const upload: Going = {
      name,
      channelId,
      stopped: false,
      progress: (fraction) => opts.onProgress?.(fraction),
      arrive: async () => {
        opts.onProgress?.(1);
        resolve({ file: { id: `F_${name}_${uploads.indexOf(upload)}` } } as never);
        await rest();
      },
      fail: async (error) => {
        reject(error);
        await rest();
      },
    };
    opts.signal?.addEventListener("abort", () => {
      upload.stopped = true;
      reject(new ApiError(0, "aborted"));
    });
    uploads.push(upload);
    return promise;
  });
  const send = spyOnEndpoint(client.api, endpoints.sendMessage).mockResolvedValue({
    message: { channelId: "elsewhere" },
  } as never);
  const remove = spyOnEndpoint(client.api, endpoints.removeUpload).mockResolvedValue({ ok: true });
  const removed = () => remove.mock.calls.map(([input]) => input.params.id);
  const sent = () => send.mock.calls.map(([input]) => [input.body.text, input.body.fileIds]);
  return { client, early: earlyUploadsOf(client), uploads, send, sent, removed, remove };
}

const file = (name: string) => new File(["some words"], name, { type: "text/plain" });
const names = (uploads: Going[]) => uploads.map((u) => u.name);
const noRoom = new ApiError(507, "storage_quota_exceeded");

describe("a file attached and then sent", () => {
  it("is uploaded once, and its message waits for it and names its files in their order", async () => {
    const { client, early, uploads, sent } = setup();
    const [a, b] = [file("a"), file("b")];
    early.attach("C1", a);
    early.attach("C1", b);
    early.attach("C1", a);
    // One at a time.
    expect(names(uploads)).toEqual(["a"]);
    uploads[0]!.progress(0.5);
    client.send("C1", "Both", { files: [a, b] });
    await rest();
    // The bar starts from what has gone already: half of the first of two.
    expect(client.state.pending[0]!.uploadProgress).toBe(0.25);
    await uploads[0]!.arrive();
    expect(sent()).toEqual([]);
    await uploads[1]!.arrive();
    expect(names(uploads)).toEqual(["a", "b"]);
    expect(sent()).toEqual([["Both", ["F_a_0", "F_b_1"]]]);
  });

  it("goes at once when it is attached and sent with nothing begun", async () => {
    const { client, uploads, sent } = setup();
    client.send("C1", "Now", { files: [file("a")] });
    await rest();
    await uploads[0]!.arrive();
    expect(sent()).toEqual([["Now", ["F_a_0"]]]);
  });

  it("does not wait for one that waits unsent in another conversation, nor let the next one go first", async () => {
    const { client, early, uploads, sent } = setup();
    const [film, notes, c, d] = [file("film"), file("notes"), file("c"), file("d")];
    early.attach("C1", film);
    early.attach("C1", notes);
    early.attach("C2", c);
    early.attach("C2", d);
    expect(names(uploads)).toEqual(["film"]);
    client.send("C2", "Look", { files: [c, d] });
    await rest();
    expect(names(uploads)).toEqual(["film", "c"]);
    // The film ends while the message still goes: the unsent notes wait for all of it.
    await uploads[0]!.arrive();
    await uploads[1]!.arrive();
    expect(names(uploads)).toEqual(["film", "c", "d"]);
    await uploads[2]!.arrive();
    expect(sent()).toEqual([["Look", ["F_c_1", "F_d_2"]]]);
    expect(names(uploads)).toEqual(["film", "c", "d", "notes"]);
  });

  it("goes again after a lost connection, once", async () => {
    const { client, early, uploads, sent } = setup();
    const a = file("a");
    early.attach("C1", a);
    await uploads[0]!.fail(new ApiError(0, "network_error"));
    expect(names(uploads)).toEqual(["a"]);
    client.store.setState({ status: "reconnecting" });
    client.store.setState({ status: "online" });
    expect(names(uploads)).toEqual(["a", "a"]);
    client.send("C1", "Here", { files: [a] });
    await uploads[1]!.arrive();
    expect(sent()).toEqual([["Here", ["F_a_1"]]]);
    expect(uploads).toHaveLength(2);
  });

  it("is uploaded once more, and only once, when the server cleared it after a day", async () => {
    const { client, early, uploads, send, sent } = setup();
    const a = file("a");
    early.attach("C1", a);
    await uploads[0]!.arrive();
    send.mockRejectedValueOnce(new ApiError(400, "invalid_attachments"));
    client.send("C1", "From yesterday", { files: [a] });
    await rest();
    await uploads[1]!.arrive();
    expect(sent()).toEqual([
      ["From yesterday", ["F_a_0"]],
      ["From yesterday", ["F_a_1"]],
    ]);

    const gone = file("gone");
    early.attach("C1", gone);
    await uploads[2]!.arrive();
    send.mockRejectedValue(new ApiError(400, "invalid_attachments"));
    client.send("C1", "Never there", { files: [gone] });
    await rest();
    await uploads[3]!.arrive();
    expect(uploads).toHaveLength(4);
    expect(client.state.pending.at(-1)!.failureReason).toBe(
      "The attached files are no longer on the workspace. Press Retry to upload them again.",
    );
  });
});

describe("a file attached and then removed", () => {
  it("is stopped on its way, and deleted once it has arrived", async () => {
    const { early, uploads, removed } = setup();
    const [a, b, c] = [file("a"), file("b"), file("c")];
    for (const f of [a, b, c]) early.attach("C1", f);
    uploads[0]!.progress(0.5);
    early.drop(a);
    await rest();
    expect(uploads[0]!.stopped).toBe(true);
    // One still waiting its turn never goes.
    early.drop(c);
    expect(names(uploads)).toEqual(["a", "b"]);
    await uploads[1]!.arrive();
    expect(removed()).toEqual([]);
    early.drop(b);
    expect(removed()).toEqual(["F_b_1"]);
    await rest();
    expect(names(uploads)).toEqual(["a", "b"]);
  });

  it("is deleted when its last byte had gone and only the answer was still to come", async () => {
    const { early, uploads, removed } = setup();
    const a = file("a");
    early.attach("C1", a);
    uploads[0]!.progress(1);
    early.drop(a);
    // Stopped now, it would lie on the server under an id nobody was told.
    expect(uploads[0]!.stopped).toBe(false);
    await uploads[0]!.arrive();
    expect(removed()).toEqual(["F_a_0"]);
  });

  it("is asked to be deleted again until the server answers, and not after it said no", async () => {
    const { early, uploads, remove, removed } = setup();
    const [a, b] = [file("a"), file("b")];
    early.attach("C1", a);
    await uploads[0]!.arrive();
    early.attach("C1", b);
    await uploads[1]!.arrive();
    vi.useFakeTimers();
    remove.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    early.drop(a);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(removed()).toEqual(["F_a_0", "F_a_0"]);
    // An older server has no such route, and a sent file is not to be taken back.
    remove.mockRejectedValue(new ApiError(404, "http_error"));
    early.drop(b);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(removed()).toEqual(["F_a_0", "F_a_0", "F_b_1"]);
  });

  it("goes the same way when its message is discarded", async () => {
    const { client, early, uploads, send, removed } = setup();
    const a = file("a");
    early.attach("C1", a);
    await uploads[0]!.arrive();
    send.mockRejectedValueOnce(new ApiError(403, "channel_archived"));
    client.send("C1", "No", { files: [a] });
    await rest();
    client.discardSend(client.state.pending[0]!.nonce);
    expect(removed()).toEqual(["F_a_0"]);
  });
});

describe("a file the workspace will not take", () => {
  it.each([
    ["for room", noRoom, "The workspace has no room left for files."],
    [
      "for size",
      new ApiError(413, "file_too_large"),
      "A file is over this workspace's size limit.",
    ],
    ["for time", new ApiError(0, "upload_timeout"), "This upload took longer than 5 minutes"],
  ])(
    "is refused %s while it is written, and not sent again until Retry",
    async (_, error, said) => {
      const { client, early, uploads, sent } = setup();
      const heard = vi.fn();
      early.subscribe(heard);
      const a = file("a");
      early.attach("C1", a);
      await uploads[0]!.fail(error);
      expect(early.refusalOf(a)).toBe(error);
      expect(heard).toHaveBeenCalled();
      // Not by itself either.
      client.store.setState({ status: "reconnecting" });
      client.store.setState({ status: "online" });

      client.send("C1", "The recording", { files: [a] });
      await rest();
      expect(uploads).toHaveLength(1);
      expect(sent()).toEqual([]);
      expect(client.state.pending[0]!.failureReason).toContain(said);

      client.retrySend(client.state.pending[0]!.nonce);
      await rest();
      await uploads[1]!.arrive();
      expect(sent()).toEqual([["The recording", ["F_a_1"]]]);
      expect(early.refusalOf(a)).toBeNull();
    },
  );
});

describe("early uploads make way", () => {
  it("for a call: one going starts over after it, and one sent meanwhile goes at once", async () => {
    const { client, early, uploads, sent } = setup();
    const [film, notes] = [file("film"), file("notes")];
    early.attach("C1", film);
    uploads[0]!.progress(0.4);
    client.store.setState({ huddle: { channelId: "C1" } as never });
    await rest();
    expect(uploads[0]!.stopped).toBe(true);
    early.attach("C2", notes);
    await rest();
    expect(uploads).toHaveLength(1);

    client.send("C2", "The notes", { files: [notes] });
    await rest();
    expect(names(uploads)).toEqual(["film", "notes"]);
    await uploads[1]!.arrive();
    expect(sent()).toEqual([["The notes", ["F_notes_1"]]]);

    client.store.setState({ huddle: null });
    expect(names(uploads)).toEqual(["film", "notes", "film"]);

    // A call that begins while a sent message's file goes lets it go on.
    client.send("C1", "The film", { files: [film] });
    await rest();
    client.store.setState({ huddle: { channelId: "C1" } as never });
    await rest();
    expect(uploads[2]!.stopped).toBe(false);
  });

  it.each(["signing out", "a sign-in that ended"])("for good on %s", async (how) => {
    const { client, early, uploads } = setup();
    early.attach("C1", file("a"));
    early.attach("C1", file("b"));
    if (how === "signing out") client.destroy();
    else client.store.setState({ status: "auth_failed" });
    await rest();
    expect(uploads[0]!.stopped).toBe(true);
    early.attach("C1", file("c"));
    await rest();
    expect(names(uploads)).toEqual(["a"]);
  });

  it("until the workspace is reached", async () => {
    const { client, early, uploads } = setup();
    client.store.setState({ status: "reconnecting" });
    early.attach("C1", file("a"));
    expect(uploads).toHaveLength(0);
    client.store.setState({ status: "online" });
    expect(names(uploads)).toEqual(["a"]);
  });
});

describe("a file attached and then scheduled", () => {
  const later = Date.UTC(2099, 0, 5, 9);
  function scheduling() {
    const made = setup();
    const kept = new Map<string, unknown>();
    const sends = new ScheduledSends(made.client, {
      storage: {
        get: async <T>(key: string) => (kept.get(key) ?? null) as T | null,
        set: async (key: string, value: unknown) => void kept.set(key, value),
      },
    });
    const schedule = spyOnEndpoint(made.client.api, endpoints.scheduleMessage);
    const ids = () => schedule.mock.calls.map(([input]) => input.body.fileIds);
    return { ...made, sends, schedule, ids };
  }

  it("is uploaded once, and again when it is sent as well", async () => {
    const { client, early, uploads, sends, schedule, ids, sent } = scheduling();
    schedule.mockResolvedValue({ scheduled: { id: "S1" } } as never);
    const a = file("a");
    early.attach("C1", a);
    await uploads[0]!.arrive();
    const answer = await sends.schedule(
      { channelId: "C1" },
      { text: "", files: [a], sendAt: later },
    );
    expect(answer.ok).toBe(true);
    expect(ids()).toEqual([["F_a_0"]]);
    expect(uploads).toHaveLength(1);
    // The scheduled message holds that upload, so a message now needs its own.
    client.send("C1", "Now too", { files: [a] });
    await rest();
    await uploads[1]!.arrive();
    expect(sent()).toEqual([["Now too", ["F_a_1"]]]);
  });

  it("is uploaded once more when the server cleared it, and says so the second time", async () => {
    const { early, uploads, sends, schedule, ids } = scheduling();
    schedule.mockRejectedValue(new ApiError(400, "invalid_attachments"));
    const a = file("a");
    early.attach("C1", a);
    await uploads[0]!.arrive();
    const answer = sends.schedule({ channelId: "C1" }, { text: "", files: [a], sendAt: later });
    await expect.poll(() => uploads.length).toBe(2);
    await uploads[1]!.arrive();
    expect((await answer).ok).toBe(false);
    expect(ids()).toEqual([["F_a_0"], ["F_a_1"]]);
  });

  it("goes on uploading when scheduling is stopped, as it is still attached", async () => {
    const { early, uploads, sends, schedule } = scheduling();
    const a = file("a");
    early.attach("C1", a);
    const stop = new AbortController();
    const answer = sends.schedule(
      { channelId: "C1" },
      { text: "", files: [a], sendAt: later },
      stop.signal,
    );
    await rest();
    stop.abort();
    expect(await answer).toMatchObject({ ok: false, saved: null });
    expect(uploads[0]!.stopped).toBe(false);
    await uploads[0]!.arrive();
    expect(schedule).not.toHaveBeenCalled();
  });
});
