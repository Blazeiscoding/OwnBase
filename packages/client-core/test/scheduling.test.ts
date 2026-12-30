import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import type { ScheduledMessage, User } from "@ownbase/protocol";
import { ApiError, ScheduledSends, WorkspaceClient } from "../src/index.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const copy = new Blob(["small"], { type: "image/webp" });
// Node has no canvas to make one with.
vi.mock("../src/picturePreview.js", () => ({ makePicturePreview: async () => copy }));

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

const later = Date.UTC(2099, 0, 5, 9);

const queued = (text: string): ScheduledMessage => ({
  id: "S1",
  channelId: "C1",
  userId: sam.id,
  text,
  threadRootId: null,
  broadcast: false,
  fileIds: [],
  sendAt: later,
  createdAt: 0,
  status: "queued",
  failureReason: null,
  attempts: 0,
  messageId: null,
  repeat: null,
});

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

/** A signed-in client that never connects, and a device that keeps what it is given. */
function setup() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({ self: sam, users: { U_SAM: sam } });
  const kept = new Map<string, unknown>();
  const host = {
    storage: {
      get: async <T>(key: string) => (kept.get(key) ?? null) as T | null,
      set: async (key: string, value: unknown) => {
        if (value === null) kept.delete(key);
        else kept.set(key, value);
      },
    },
  };
  return { client, kept, sends: new ScheduledSends(client, host) };
}

describe("scheduling a message", () => {
  it("asks again with the same request when the answer was lost, so it is scheduled once", async () => {
    const { client, kept, sends } = setup();
    const schedule = spyOnEndpoint(client.api, endpoints.scheduleMessage)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ scheduled: queued("Ship it") });
    const place = { channelId: "C1" };

    const lost = await sends.schedule(place, { text: " Ship it ", files: [], sendAt: later });
    expect(lost).toMatchObject({ ok: false, saved: { text: "Ship it", sendAt: later } });
    expect(kept.size).toBe(1);
    const saved = await sends.saved(place);
    expect(saved).toEqual({ request: (lost as { saved: unknown }).saved });

    const checked = await sends.check(place, (saved as { request: never }).request);
    expect(checked).toMatchObject({ ok: true, scheduled: { id: "S1" } });
    expect(schedule.mock.calls[1]![0].body.nonce).toBe(schedule.mock.calls[0]![0].body.nonce);
    expect(kept.size).toBe(0);
  });

  it("keeps the draft and the saved request while its code cannot be fetched, and works once it can", async () => {
    const { client, sends } = setup();
    const schedule = spyOnEndpoint(client.api, endpoints.scheduleMessage).mockResolvedValue({
      scheduled: queued("Ship it"),
    });
    const place = { channelId: "C1" };
    const draft = { text: "Ship it", files: [], sendAt: later };
    const request = { nonce: "N1", text: "Ship it", sendAt: later };
    const load = vi.spyOn(sends, "load").mockRejectedValue(new TypeError("Failed to fetch"));

    expect(await sends.schedule(place, draft)).toEqual({
      ok: false,
      reason:
        "Send later could not load. Check your connection and try again. Your draft is still here.",
      saved: null,
    });
    expect(await sends.check(place, request)).toMatchObject({ ok: false, saved: request });
    expect(schedule).not.toHaveBeenCalled();

    load.mockRestore();
    expect(await sends.schedule(place, draft)).toMatchObject({ ok: true });
  });

  it("does not upload a file again when scheduling is tried again", async () => {
    const { client, sends } = setup();
    const upload = vi
      .spyOn(client.api, "uploadFile")
      .mockResolvedValue({ file: { id: "F1" } } as never);
    spyOnEndpoint(client.api, endpoints.scheduleMessage)
      .mockRejectedValueOnce(new ApiError(500, "http_error"))
      .mockResolvedValueOnce({ scheduled: queued("") });
    const file = new File(["1,2,3"], "numbers.csv", { type: "text/csv" });
    const draft = { text: "", files: [file], sendAt: later };
    await sends.schedule({ channelId: "C1" }, draft);
    await sends.forget({ channelId: "C1" });
    await sends.schedule({ channelId: "C1" }, draft);
    expect(upload).toHaveBeenCalledOnce();
  });

  describe("with a picture", () => {
    const photo = new File(["a large photo"], "beach.jpg", { type: "image/jpeg" });
    const draft = { text: "", files: [photo], sendAt: later };

    function withPicture() {
      const { client, sends } = setup();
      vi.spyOn(client.api, "uploadFile").mockResolvedValue({ file: { id: "F1" } } as never);
      const sendCopy = vi.spyOn(client.api, "uploadFilePreview");
      const schedule = spyOnEndpoint(client.api, endpoints.scheduleMessage).mockResolvedValue({
        scheduled: queued(""),
      });
      return { sends, sendCopy, schedule };
    }

    it("uploads its smaller copy before scheduling, and schedules without one that fails", async () => {
      const { sends, sendCopy, schedule } = withPicture();
      sendCopy.mockImplementationOnce(async () => {
        expect(schedule).not.toHaveBeenCalled();
        return { file: { id: "F1" } } as never;
      });
      expect(await sends.schedule({ channelId: "C1" }, draft)).toMatchObject({ ok: true });
      expect(sendCopy.mock.calls[0]!.slice(0, 2)).toEqual(["F1", copy]);

      sendCopy.mockRejectedValueOnce(new ApiError(0, "network_error"));
      expect(await sends.schedule({ channelId: "C1" }, draft)).toMatchObject({ ok: true });
      expect(sendCopy).toHaveBeenCalledTimes(2);
      expect(schedule.mock.calls.map(([input]) => input.body.fileIds)).toEqual([["F1"], ["F1"]]);
    });

    it("schedules nothing when stopped while the copy uploads", async () => {
      const { sends, sendCopy, schedule } = withPicture();
      const stop = new AbortController();
      sendCopy.mockImplementationOnce(async (_id, _copy, signal) => {
        stop.abort();
        expect(signal?.aborted).toBe(true);
        throw new ApiError(0, "aborted");
      });
      const answer = await sends.schedule({ channelId: "C1" }, draft, stop.signal);
      expect(answer).toMatchObject({ ok: false, saved: null });
      expect(schedule).not.toHaveBeenCalled();
    });
  });
});
