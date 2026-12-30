import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { Api, ApiError } from "../src/index.js";

/** What each request asked for, answered by `answer`. */
function serve(answer: (url: string) => Response) {
  const asked: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return answer(url);
    }),
  );
  return asked;
}

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the client's REST transport", () => {
  it("keeps every id in its own path segment, whatever it holds", async () => {
    const asked = serve(() => ok({ ok: true }));
    const api = new Api("http://host", "token");
    await api.call(endpoints.addReaction, { params: { id: "M/1", emoji: "#?" } });
    await api.call(endpoints.removeChannelMember, { params: { id: "C 1", userId: "U%2F" } });
    await api.call(endpoints.revokeInvite, { params: { code: "a/b" } });
    expect(asked.map((a) => a.url)).toEqual([
      "http://host/api/messages/M%2F1/reactions/%23%3F",
      "http://host/api/channels/C%201/members/U%252F",
      "http://host/api/invites/a%2Fb",
    ]);
    expect(asked[0]!.init.headers).toEqual({ authorization: "Bearer token" });
  });

  it("gives up on a call after the time its endpoint allows", async () => {
    const allowed: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      allowed.push(ms);
      return AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
    });
    serve(() => ok({}));
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      init?.signal?.throwIfAborted();
      return ok({});
    });
    const api = new Api("http://host", "token");
    await expect(
      api.call(endpoints.sendMessage, { params: { id: "C1" }, body: { text: "hi", nonce: "n1" } }),
    ).rejects.toThrow("timed out");
    await expect(api.call(endpoints.me)).rejects.toThrow("timed out");
    expect(allowed).toEqual([endpoints.sendMessage.timeoutMs, endpoints.me.timeoutMs]);
  });

  it("reads a refusal into its code, its words and how long to wait", async () => {
    serve(
      () =>
        new Response(JSON.stringify({ error: "too_many_requests", message: "Slow down." }), {
          status: 429,
          headers: { "retry-after": "3" },
        }),
    );
    const refused = await new Api("http://host").call(endpoints.me).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({
      status: 429,
      code: "too_many_requests",
      message: "Slow down.",
      retryAfterMs: 3000,
    });
  });

  it("asks once who it is for the changes refused until then, and sends each again", async () => {
    let confirmed = false;
    const asked = serve(() =>
      confirmed
        ? ok({ name: "Rocket" })
        : new Response(JSON.stringify({ error: "confirm_required", message: "Sign in again." }), {
            status: 403,
          }),
    );
    const api = new Api("http://host", "token");
    const change = () => api.call(endpoints.renameWorkspace, { body: { name: "Rocket" } });
    // Nobody here to ask: the server's own words stand.
    await expect(change()).rejects.toMatchObject({
      code: "confirm_required",
      message: "Sign in again.",
    });

    const ask = vi.fn(async () => (await Promise.resolve(), (confirmed = true)));
    api.confirmWith(ask);
    asked.length = 0;
    await expect(Promise.all([change(), change()])).resolves.toHaveLength(2);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(4);
    expect(asked[2]!.init.body).toBe(asked[0]!.init.body);

    // One refused even so is refused, not asked about for ever.
    confirmed = false;
    ask.mockImplementation(async () => true);
    asked.length = 0;
    await expect(change()).rejects.toMatchObject({ code: "confirm_required" });
    expect(asked).toHaveLength(2);

    // Someone who would rather not sends nothing more.
    ask.mockImplementation(async () => false);
    asked.length = 0;
    await expect(change()).rejects.toMatchObject({ code: "confirm_cancelled" });
    expect(asked).toHaveLength(1);
  });

  it("asks for nothing but a ticket before a download", async () => {
    const asked = serve(() => ok({ token: "a".repeat(64), expiresAt: 1 }));
    const url = await new Api("http://host", "token").downloadUrl("F/1");
    expect(asked.map((a) => `${a.init.method} ${a.url}`)).toEqual([
      "POST http://host/api/files/F%2F1/download-token",
    ]);
    expect(url).toBe(`http://host/api/files/F%2F1?download=${"a".repeat(64)}`);
  });

  it("asks for a media ticket before a video plays in place", async () => {
    const asked = serve(() => ok({ token: "b".repeat(64), expiresAt: 1 }));
    const url = await new Api("http://host", "token").mediaUrl("F/1");
    expect(asked.map((a) => `${a.init.method} ${a.url}`)).toEqual([
      "POST http://host/api/files/F%2F1/media-token",
    ]);
    expect(url).toBe(`http://host/api/files/F%2F1?media=${"b".repeat(64)}`);
  });

  it("asks for a file's start by range, and cuts a whole file to it", async () => {
    const asked = serve(() => new Response("0123456789", { status: 206 }));
    const api = new Api("http://host", "token");
    const start = () => api.callBytes(endpoints.file, { params: { id: "F1" } }, { range: [0, 3] });
    expect(await (await start()).text()).toBe("0123456789");
    expect(asked[0]!.init.headers).toEqual({ authorization: "Bearer token", range: "bytes=0-3" });
    serve(() => new Response("0123456789", { status: 200 }));
    expect(await (await start()).text()).toBe("0123");
  });

  it("refuses a whole file sent for an exact part, without reading it", async () => {
    let pulled = 0;
    const cancel = vi.fn();
    const body = () =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel,
      });
    const part = () =>
      new Api("http://host", "token").callBytes(
        endpoints.file,
        { params: { id: "F1" } },
        { range: [4096, 8191], exact: true },
      );
    serve(() => new Response(body(), { status: 200 }));
    await expect(part()).rejects.toMatchObject({ status: 200, code: "http_error" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(pulled).toBeLessThan(3);
    const asked = serve(() => new Response("part", { status: 206 }));
    expect(await (await part()).text()).toBe("part");
    expect(asked[0]!.init.headers).toMatchObject({ range: "bytes=4096-8191" });
  });

  it("reads only the asked-for start of a whole file a server sends anyway", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode("0123456789");
    // An endless body, as a multi-gigabyte log would be for this purpose.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    serve(
      () =>
        new Response(body, {
          status: 200,
          headers: { "accept-ranges": "none", "content-type": "text/plain" },
        }),
    );
    const start = await new Api("http://host", "token").callBytes(
      endpoints.file,
      { params: { id: "F1" } },
      { range: [0, 24] },
    );
    expect(await start.text()).toBe("0123456789012345678901234");
    expect(start.type).toBe("text/plain");
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });
});

describe("an upload that runs out of time", () => {
  const LIMIT = endpoints.uploadFile.timeoutMs;

  /** Uploads a file whose progress the test reports; `code` is how it failed. */
  function upload() {
    vi.useFakeTimers();
    const request = Object.assign(new EventTarget(), {
      upload: new EventTarget(),
      open: () => {},
      setRequestHeader: () => {},
      send: () => {},
    });
    vi.stubGlobal(
      "XMLHttpRequest",
      vi.fn(function () {
        return request;
      }),
    );
    const code = new Api("http://host", "token").uploadFile("C1", new Blob(["x"]), "x.bin").then(
      () => "sent",
      (error: ApiError) => error.code,
    );
    return {
      /** Reports `from` to `to` of the file going, once a second, over `ms`. */
      moves(from: number, to: number, ms: number) {
        for (let at = 1000; at <= ms; at += 1000) {
          vi.advanceTimersByTime(1000);
          const loaded = from + ((to - from) * at) / ms;
          request.upload.dispatchEvent(
            Object.assign(new Event("progress"), { lengthComputable: true, loaded, total: 1 }),
          );
        }
      },
      stalls: (ms: number) => void vi.advanceTimersByTime(ms),
      timesOut() {
        request.dispatchEvent(new Event("timeout"));
        return code;
      },
    };
  }

  afterEach(() => void vi.useRealTimers());

  it("was too slow when the file was still on its way", async () => {
    const file = upload();
    file.moves(0, 0.9, LIMIT);
    expect(await file.timesOut()).toBe("upload_timeout");
  });

  it("was lost when nothing moved at the end", async () => {
    const file = upload();
    file.moves(0, 0.5, LIMIT / 2);
    file.stalls(LIMIT / 2);
    expect(await file.timesOut()).toBe("network_error");
  });

  it("was lost when the device slept in the middle and the rest would have fitted", async () => {
    const file = upload();
    file.moves(0, 0.4, LIMIT * 0.2);
    file.stalls(LIMIT * 0.7);
    file.moves(0.4, 0.6, LIMIT * 0.1);
    expect(await file.timesOut()).toBe("network_error");
  });

  it("was too slow for this line even without the sleep", async () => {
    const file = upload();
    file.moves(0, 0.1, LIMIT * 0.3);
    file.stalls(LIMIT * 0.5);
    file.moves(0.1, 0.2, LIMIT * 0.2);
    expect(await file.timesOut()).toBe("upload_timeout");
  });
});
