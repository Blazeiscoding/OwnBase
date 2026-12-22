import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import type { Channel, Message } from "@ownbase/protocol";
import { ApiError, WorkspaceClient, type Api } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { spyOnEndpoint } from "./endpointSpy.js";

network({ offline: true });

/**
 * History transfers stop once nothing will use them, and an identical request
 * joins the one already on its way (REV-05). A transfer stopped on purpose is
 * not an error: whoever asked hears nothing went wrong.
 */
const channel = (id: string): Channel => ({
  id,
  type: "public",
  name: id.toLowerCase(),
  topic: "",
  description: "",
  creatorId: "U1",
  archived: false,
  createdAt: 0,
});

const message = (id: string, channelId = "C1", seq = 1): Message => ({
  id,
  channelId,
  userId: "U1",
  text: `message ${id}`,
  threadRootId: null,
  broadcast: false,
  seq,
  createdAt: 0,
  editedAt: null,
  nonce: null,
  replyCount: 0,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
});

/** Requests that wait to be answered, and fail as fetch does when their signal stops them. */
function held<T>() {
  const calls: { signal?: AbortSignal; answer: (value: T) => void; fail: (e: unknown) => void }[] =
    [];
  const start = (signal?: AbortSignal) =>
    new Promise<T>((answer, fail) => {
      signal?.addEventListener("abort", () =>
        fail(new DOMException("The operation was aborted.", "AbortError")),
      );
      calls.push({ signal, answer, fail });
    });
  return { calls, start };
}

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

function client(channelIds = ["C1"]) {
  const c = new WorkspaceClient("http://127.0.0.1:9", "token");
  clients.push(c);
  c.store.setState({
    status: "online",
    lastSeq: 1,
    channels: Object.fromEntries(channelIds.map((id) => [id, channel(id)])),
    memberships: Object.fromEntries(channelIds.map((id) => [id, 0])),
  });
  return c;
}

type Page = Awaited<ReturnType<Api["listMessages"]>>;

describe("history requests (REV-05)", () => {
  it("shares one request between identical first loads of a conversation", async () => {
    const c = client();
    const pages = held<Page>();
    const list = vi
      .spyOn(c.api, "listMessages")
      .mockImplementation((_id, opts) => pages.start(opts?.signal));
    const first = c.history.loadTimeline("C1");
    const second = c.history.loadTimeline("C1");
    expect(list).toHaveBeenCalledTimes(1);
    pages.calls[0]!.answer({ messages: [message("M1")], readThroughSeq: 1, seq: 1 });
    await Promise.all([first, second]);
    expect(timelineMessages(c.state, "C1").map((m) => m.id)).toEqual(["M1"]);
  });

  it("stops the transfer a jump replaces, and the replaced load settles without an error", async () => {
    const c = client();
    const pages = held<Page>();
    vi.spyOn(c.api, "listMessages").mockImplementation((_id, opts) => pages.start(opts?.signal));
    spyOnEndpoint(c.api, endpoints.listMessagesAround).mockResolvedValue({
      messages: [message("M5", "C1", 5)],
      hasMoreOlder: true,
      hasMoreNewer: true,
      threadRootId: null,
      seq: 1,
    });
    const tail = c.history.loadTimeline("C1");
    await c.history.jumpToMessage("C1", "M5");
    expect(pages.calls[0]!.signal?.aborted).toBe(true);
    await expect(tail).resolves.toBeUndefined();
    expect(timelineMessages(c.state, "C1").map((m) => m.id)).toEqual(["M5"]);
  });

  it("still reports a failure that was nobody's choice", async () => {
    const c = client();
    vi.spyOn(c.api, "listMessages").mockRejectedValue(new ApiError(500, "http_error"));
    await c.history.loadTimeline("C1");
    expect(c.state.timelineStatus.C1).toEqual({ loading: null, error: "initial" });
  });
});
