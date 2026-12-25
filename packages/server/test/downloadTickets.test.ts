import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceServer } from "../src/server.js";
import { byteRange, FILE_CONTENT_SECURITY_POLICY } from "../src/files/feature.js";
import { CONTENT_SECURITY_POLICY } from "../src/securityHeaders.js";
import * as harness from "./harness.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * Download tickets: the one-shot, short-lived stand-in for the Authorization
 * header a browser cannot send on the navigation that saves a file. Whoever
 * spends one must still pass every check its issuer passed.
 */
let server: WorkspaceServer;
let directory: string;
let base: string;
let owner: { token: string; id: string };
let member: { token: string; id: string };

async function request(path: string, token?: string, method = "GET", body?: unknown) {
  const { status, body: data } = await harness.request(base, path, { body, method, token });
  return { status, data };
}

const register = (handle: string) => harness.register(base, handle);

async function upload(
  channelId: string,
  token: string,
  text = "the quarterly numbers",
  type = "text/plain",
  name = "numbers.txt",
) {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(text)], { type }), name);
  const res = await fetch(`${base}/api/channels/${channelId}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { file: { id: string } }).file.id;
}

const issue = (fileId: string, token: string) =>
  request(`/api/files/${fileId}/download-token`, token, "POST");

/**
 * Spends a ticket the way a browser does: a plain GET with no header. The
 * body is always read, or the open response would hold the server's stop.
 */
async function spend(fileId: string, ticket: string, method = "GET") {
  const res = await fetch(`${base}/api/files/${fileId}?download=${ticket}`, { method });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

beforeEach(async () => {
  directory = tempDir("tickets");
  ({ server, base } = await startServer({
    dataDir: directory,
    // The cap test issues more tickets in a row than rationing lets through.
    rateLimits: false,
  }));
  owner = await register("owner");
  member = await register("member");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server.stop();
  removeDir(directory);
});

describe("download tickets", () => {
  it("downloads once as an attachment, then never again", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const issued = await issue(fileId, member.token);
    expect(issued.status).toBe(200);
    expect(issued.data.token).toMatch(/^[a-f0-9]{64}$/);
    expect(issued.data.expiresAt - Date.now()).toBeGreaterThan(55_000);
    expect(issued.data.expiresAt - Date.now()).toBeLessThanOrEqual(60_000);

    const first = await spend(fileId, issued.data.token);
    expect(first.status).toBe(200);
    expect(first.text).toBe("the quarterly numbers");
    expect(first.headers.get("content-disposition")).toBe(
      "attachment; filename*=UTF-8''numbers.txt",
    );
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("referrer-policy")).toBe("no-referrer");

    expect((await spend(fileId, issued.data.token)).status).toBe(404);
  });

  it("is spent by two requests at once only once", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const { data } = await issue(fileId, member.token);
    const results = await Promise.all([spend(fileId, data.token), spend(fileId, data.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
  });

  it("opens only the file it was issued for, and only when well formed", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const otherId = await upload(general, owner.token, "something else");
    const { data } = await issue(fileId, member.token);
    // Tried on the wrong file, the ticket is used up rather than left to retry.
    expect((await spend(otherId, data.token)).status).toBe(404);
    expect((await spend(fileId, data.token)).status).toBe(404);

    for (const malformed of ["", "abc", "z".repeat(64), data.token.toUpperCase()]) {
      expect((await spend(fileId, malformed)).status).toBe(404);
    }
    // A HEAD cannot spend one, so a link checker never uses it up.
    const fresh = (await issue(fileId, member.token)).data.token;
    expect((await spend(fileId, fresh, "HEAD")).status).toBe(404);
    expect((await spend(fileId, fresh)).status).toBe(200);
  });

  it("expires sixty seconds after it was issued", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const early = (await issue(fileId, member.token)).data.token;
    const late = (await issue(fileId, member.token)).data.token;

    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 59_000);
    expect((await spend(fileId, early)).status).toBe(200);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 60_001);
    expect((await spend(fileId, late)).status).toBe(404);
  });

  it("dies with the session that asked for it, but not with the account's others", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const laptop = member.token;
    const phone = (
      await request("/api/auth/login", undefined, "POST", {
        handle: "member",
        password: "password123",
      })
    ).data.token as string;
    const fromLaptop = (await issue(fileId, laptop)).data.token;
    const fromPhone = (await issue(fileId, phone)).data.token;

    // Spending signs in as the session that asked, before and after reading the disk.
    expect((await request("/api/auth/logout", laptop, "POST")).status).toBe(200);
    expect((await spend(fileId, fromLaptop)).status).toBe(404);
    expect((await spend(fileId, fromPhone)).status).toBe(200);
  });

  it("is refused after its holder leaves or is removed from a private room", async () => {
    const room = await request("/api/channels", owner.token, "POST", {
      type: "private",
      name: "leads",
      memberIds: [member.id],
    });
    expect(room.status).toBe(201);
    const roomId = room.data.channel.id as string;
    const fileId = await upload(roomId, owner.token);

    const beforeRemoval = (await issue(fileId, member.token)).data.token;
    expect(
      (await request(`/api/channels/${roomId}/members/${member.id}`, owner.token, "DELETE")).status,
    ).toBe(200);
    expect((await spend(fileId, beforeRemoval)).status).toBe(404);
    // And none is issued to someone outside the room.
    expect((await issue(fileId, member.token)).status).toBe(404);

    // Leaving has the same effect as being removed.
    const outsider = await register("outsider");
    await request(`/api/channels/${roomId}/invite-member`, owner.token, "POST", {
      userId: outsider.id,
    });
    const beforeLeaving = (await issue(fileId, outsider.token)).data.token;
    expect((await request(`/api/channels/${roomId}/leave`, outsider.token, "POST")).status).toBe(
      200,
    );
    expect((await spend(fileId, beforeLeaving)).status).toBe(404);
  });
});

const VIDEO = "0123456789abcdefghij";
const uploadVideo = (channelId: string, token: string) =>
  upload(channelId, token, VIDEO, "video/mp4", "clip.mp4");
const issueMedia = (fileId: string, token: string) =>
  request(`/api/files/${fileId}/media-token`, token, "POST");

/** Plays a range the way a video element does: a GET with no session, by its address. */
async function play(fileId: string, ticket: string, range?: string, method = "GET") {
  const res = await fetch(`${base}/api/files/${fileId}?media=${ticket}`, {
    method,
    headers: range ? { range } : {},
  });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

describe("media tickets", () => {
  it("play a video in place, a range at a time, many times", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await uploadVideo(general, owner.token);
    const issued = await issueMedia(fileId, member.token);
    expect(issued.status).toBe(200);
    expect(issued.data.token).toMatch(/^[a-f0-9]{64}$/);

    const first = await play(fileId, issued.data.token, "bytes=0-3");
    expect(first.status).toBe(206);
    expect(first.text).toBe("0123");
    expect(first.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''clip.mp4");
    expect(first.headers.get("content-type")).toBe("video/mp4");
    expect(first.headers.get("cache-control")).toBe("no-store");
    const seek = await play(fileId, issued.data.token, "bytes=10-");
    expect(seek.status).toBe(206);
    expect(seek.text).toBe("abcdefghij");
    expect((await play(fileId, issued.data.token)).text).toBe(VIDEO);
  });

  it("are issued only for a video, to whoever can read it", async () => {
    const general = server.store.channels.byName("general")!.id;
    const textId = await upload(general, owner.token);
    expect((await issueMedia(textId, member.token)).status).toBe(404);
    const html = await upload(general, owner.token, "<script>1</script>", "text/html", "a.html");
    expect((await issueMedia(html, member.token)).status).toBe(404);
    const svg = await upload(general, owner.token, "<svg/>", "image/svg+xml", "a.svg");
    expect((await issueMedia(svg, member.token)).status).toBe(404);
    expect((await issueMedia("01ARZ3NDEKTSV4RRFFQ69G5FAV", member.token)).status).toBe(404);
  });

  it("open only the file they were issued for, and never save it", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await uploadVideo(general, owner.token);
    const otherId = await uploadVideo(general, owner.token);
    const { data } = await issueMedia(fileId, member.token);
    expect((await play(otherId, data.token)).status).toBe(404);
    // Tried on another file, it is forgotten.
    expect((await play(fileId, data.token)).status).toBe(404);

    const fresh = (await issueMedia(fileId, member.token)).data.token;
    // Not a download ticket, and not one alongside it.
    expect((await spend(fileId, fresh)).status).toBe(404);
    const both = await fetch(`${base}/api/files/${fileId}?media=${fresh}&download=${fresh}`);
    expect(both.status).toBe(404);
    await both.text();
    // Nor is a download ticket a media one.
    const download = (await issue(fileId, member.token)).data.token;
    expect((await play(fileId, download)).status).toBe(404);
    expect((await play(fileId, fresh)).status).toBe(200);
  });

  it("last ten minutes from their last use, four hours at most", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await uploadVideo(general, owner.token);
    const used = (await issueMedia(fileId, member.token)).data.token;
    const idle = (await issueMedia(fileId, member.token)).data.token;
    const realNow = Date.now.bind(Date);
    const at = (ms: number) => vi.spyOn(Date, "now").mockImplementation(() => realNow() + ms);

    at(9 * 60_000);
    expect((await play(fileId, used, "bytes=0-0")).status).toBe(206);
    at(10 * 60_000 + 1_000);
    expect((await play(fileId, idle, "bytes=0-0")).status).toBe(404);
    // Used at nine minutes, it lasts until nineteen.
    at(18 * 60_000);
    expect((await play(fileId, used, "bytes=0-0")).status).toBe(206);
    for (let minutes = 27; minutes < 240; minutes += 9) {
      at(minutes * 60_000);
      expect((await play(fileId, used, "bytes=0-0")).status).toBe(206);
    }
    at(240 * 60_000 + 1_000);
    expect((await play(fileId, used, "bytes=0-0")).status).toBe(404);
  });

  it("are checked again on every range: sign-out and leaving a room stop them", async () => {
    const room = await request("/api/channels", owner.token, "POST", {
      type: "private",
      name: "screenings",
      memberIds: [member.id],
    });
    const roomId = room.data.channel.id as string;
    const fileId = await uploadVideo(roomId, owner.token);
    const ticket = (await issueMedia(fileId, member.token)).data.token;
    expect((await play(fileId, ticket, "bytes=0-1")).status).toBe(206);
    expect(
      (await request(`/api/channels/${roomId}/members/${member.id}`, owner.token, "DELETE")).status,
    ).toBe(200);
    expect((await play(fileId, ticket, "bytes=2-3")).status).toBe(404);
    expect((await issueMedia(fileId, member.token)).status).toBe(404);

    const general = server.store.channels.byName("general")!.id;
    const open = await uploadVideo(general, owner.token);
    const mine = (await issueMedia(open, member.token)).data.token;
    expect((await play(open, mine, "bytes=0-1")).status).toBe(206);
    expect((await request("/api/auth/logout", member.token, "POST")).status).toBe(200);
    expect((await play(open, mine, "bytes=2-3")).status).toBe(404);
  });
});

describe("files by range", () => {
  const get = async (fileId: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api/files/${fileId}`, {
      headers: { authorization: `Bearer ${member.token}`, ...headers },
    });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };

  it("sends one range, the whole file, or says the range is past the end", async () => {
    const general = server.store.channels.byName("general")!.id;
    const fileId = await upload(general, owner.token);
    const whole = await get(fileId);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("content-length")).toBe("21");
    expect(whole.text).toBe("the quarterly numbers");

    const part = await get(fileId, { range: "bytes=4-12" });
    expect(part.status).toBe(206);
    expect(part.text).toBe("quarterly");
    expect(part.headers.get("content-range")).toBe("bytes 4-12/21");
    expect(part.headers.get("content-length")).toBe("9");

    const tail = await get(fileId, { range: "bytes=-7" });
    expect(tail.status).toBe(206);
    expect(tail.text).toBe("numbers");

    const past = await get(fileId, { range: "bytes=21-" });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */21");

    // Several ranges, or a condition it cannot check, get the whole file.
    expect((await get(fileId, { range: "bytes=0-1,4-5" })).status).toBe(200);
    expect((await get(fileId, { range: "bytes=0-1", "if-range": '"x"' })).status).toBe(200);
  });

  it("checks access on every range, before reading any", async () => {
    const room = await request("/api/channels", owner.token, "POST", {
      type: "private",
      name: "numbers",
      memberIds: [member.id],
    });
    const roomId = room.data.channel.id as string;
    const fileId = await upload(roomId, owner.token);
    expect((await get(fileId, { range: "bytes=0-2" })).status).toBe(206);
    await request(`/api/channels/${roomId}/members/${member.id}`, owner.token, "DELETE");
    expect((await get(fileId, { range: "bytes=0-2" })).status).toBe(404);
    expect((await get(fileId, { range: "bytes=99-" })).status).toBe(404);
  });

  it("may run nothing however it is opened in place", async () => {
    const general = server.store.channels.byName("general")!.id;
    const html = await upload(general, owner.token, "<script>alert(1)</script>", "text/html");
    for (const res of [await get(html), await get(html, { range: "bytes=0-3" })]) {
      expect(res.headers.get("content-security-policy")).toBe(FILE_CONTENT_SECURITY_POLICY);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(FILE_CONTENT_SECURITY_POLICY).toBe("sandbox; default-src 'none'");
  });

  it("saves a download under the server's usual policy, which browsers save from", async () => {
    const general = server.store.channels.byName("general")!.id;
    const html = await upload(general, owner.token, "<script>alert(1)</script>", "text/html");
    const saved = await spend(html, (await issue(html, member.token)).data.token);
    expect(saved.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(saved.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(saved.headers.get("content-security-policy")).not.toContain("sandbox");
    expect(saved.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("byteRange", () => {
  it("reads one range of bytes and nothing it does not understand", () => {
    expect(byteRange(undefined, false, 10)).toBeNull();
    expect(byteRange("bytes=0-4", false, 10)).toEqual({ start: 0, end: 4 });
    expect(byteRange("bytes=5-", false, 10)).toEqual({ start: 5, end: 9 });
    expect(byteRange("bytes=5-99", false, 10)).toEqual({ start: 5, end: 9 });
    expect(byteRange("bytes=-3", false, 10)).toEqual({ start: 7, end: 9 });
    expect(byteRange("bytes=-30", false, 10)).toEqual({ start: 0, end: 9 });
    expect(byteRange("bytes=10-", false, 10)).toBe("unsatisfiable");
    expect(byteRange("bytes=-0", false, 10)).toBe("unsatisfiable");
    expect(byteRange("bytes=0-", false, 0)).toBe("unsatisfiable");
    expect(byteRange("Bytes=0-4", false, 10)).toEqual({ start: 0, end: 4 });
    expect(byteRange("BYTES=-3", false, 10)).toEqual({ start: 7, end: 9 });
    for (const ignored of ["bytes=4-2", "bytes=-", "items=0-1", "bytes=0-1,3-4", "bytes=a-b"])
      expect(byteRange(ignored, false, 10)).toBeNull();
    expect(byteRange("bytes=0-4", true, 10)).toBeNull();
  });
});
