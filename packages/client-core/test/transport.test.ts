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
    expect(await (await api.fileStart("F1", 4)).text()).toBe("0123456789");
    expect(asked[0]!.init.headers).toEqual({ authorization: "Bearer token", range: "bytes=0-3" });
    serve(() => new Response("0123456789", { status: 200 }));
    expect(await (await api.fileStart("F1", 4)).text()).toBe("0123");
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
    const start = await new Api("http://host", "token").fileStart("F1", 25);
    expect(await start.text()).toBe("0123456789012345678901234");
    expect(start.type).toBe("text/plain");
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });
});
