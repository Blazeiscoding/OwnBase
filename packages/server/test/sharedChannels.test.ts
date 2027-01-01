import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Channel, Message, SharedChannelLink, User, WorkspaceStatus } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { ulid } from "../src/ids.js";
import { signRequest } from "../src/sharing/signing.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * Shared channels (K32): two servers, each with its own people, keep one
 * channel between them. Both run here on loopback, which the host allows
 * with allowPrivateHooks, as it would on a LAN.
 */

type Account = { token: string; id: string };
interface Side {
  server: WorkspaceServer;
  base: string;
  dataDir: string;
  owner: Account;
  member: Account;
}

let alpha: Side;
let beta: Side;

async function call<T = any>(
  base: string,
  path: string,
  token: string | null,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return {
    status: res.status,
    data: (text.startsWith("{") ? JSON.parse(text) : text) as T & { error?: string },
  };
}

async function register(base: string, handle: string): Promise<Account> {
  const made = await call<{ token: string; user: { id: string } }>(
    base,
    "/api/auth/register",
    null,
    "POST",
    { handle, displayName: handle[0]!.toUpperCase() + handle.slice(1), password: "password123" },
  );
  return { token: made.data.token, id: made.data.user.id };
}

/** A real PNG of one colour. */
function png(width = 8, height = 8): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array(width).fill([200, 90, 60]).flat()),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const folders: string[] = [];
const METRICS_TOKEN = "metrics-token-for-the-tests";

async function start(workspaceName: string, owner: string, member: string): Promise<Side> {
  const dataDir = tempDir("shared");
  folders.push(dataDir);
  const { server, base } = await startServer({
    dataDir,
    allowPrivateHooks: true,
    metricsToken: METRICS_TOKEN,
    workspaceName,
  });
  const side = {
    server,
    base,
    dataDir,
    owner: await register(base, owner),
    member: await register(base, member),
  };
  server.setPublicUrl(base);
  return side;
}

const makeChannel = async (side: Side, name: string, type: "public" | "private" = "public") =>
  (
    await call<{ channel: Channel }>(side.base, "/api/channels", side.owner.token, "POST", {
      type,
      name,
    })
  ).data.channel;

const shareCode = async (side: Side, channelId: string) =>
  call<{ link: SharedChannelLink; code: string }>(
    side.base,
    "/api/admin/shared-channels",
    side.owner.token,
    "POST",
    { channelId },
  );

const accept = (side: Side, code: string, name: string, type: "public" | "private" = "private") =>
  call<{ link: SharedChannelLink; channel: Channel }>(
    side.base,
    "/api/admin/shared-channels/accept",
    side.owner.token,
    "POST",
    { code, name, type },
  );

const post = (side: Side, token: string, channelId: string, body: Record<string, unknown>) =>
  call<{ message: Message }>(side.base, `/api/channels/${channelId}/messages`, token, "POST", body);

const messagesIn = (side: Side, channelId: string): Message[] =>
  side.server.store.messages.list({ channelId, limit: 100 }).reverse();

const remotePeople = (side: Side): User[] =>
  side.server.store.people.list().filter((user) => user.remote);

/** Pairs a fresh channel on alpha with a new private copy on beta. */
async function pair() {
  const channel = await makeChannel(alpha, "launch");
  const offered = await shareCode(alpha, channel.id);
  expect(offered.status).toBe(201);
  const joined = await accept(beta, offered.data.code, "alpha-launch");
  expect(joined.status).toBe(201);
  return { alphaChannel: channel, betaChannel: joined.data.channel, betaLink: joined.data.link };
}

beforeEach(async () => {
  alpha = await start("Alpha Works", "maya", "sam");
  beta = await start("Beta Labs", "nina", "omar");
});

afterEach(async () => {
  await alpha.server.stop();
  await beta.server.stop();
  for (const folder of folders.splice(0)) removeDir(folder);
});

describe("pairing", () => {
  it("shares a channel by code: each side has a copy, marked with the other workspace", async () => {
    const { alphaChannel, betaChannel, betaLink } = await pair();
    expect(betaLink.state).toBe("active");
    expect(betaLink.peerName).toBe("Alpha Works");
    expect(betaChannel.type).toBe("private");
    expect(betaChannel.sharing).toEqual({ workspace: "Alpha Works" });
    expect(alpha.server.store.channels.get(alphaChannel.id)!.sharing).toEqual({
      workspace: "Beta Labs",
    });

    // Beta has copies of alpha's members, who can never sign in, in its channel.
    const copies = remotePeople(beta);
    expect(copies.map((u) => [u.handle, u.displayName, u.remote]).sort()).toEqual([
      ["maya.alpha", "Maya", { workspace: "Alpha Works" }],
      ["sam.alpha", "Sam", { workspace: "Alpha Works" }],
    ]);
    for (const copy of copies)
      expect(beta.server.store.channels.isMember(betaChannel.id, copy.id)).toBe(true);
    expect(beta.server.accountCount()).toBe(2);

    // And alpha learns of beta's first member as the change comes over.
    await expect.poll(() => remotePeople(alpha).map((u) => u.handle)).toEqual(["nina.beta"]);
    const nina = remotePeople(alpha)[0]!;
    expect(alpha.server.store.channels.isMember(alphaChannel.id, nina.id)).toBe(true);

    const list = await call<{ links: SharedChannelLink[] }>(
      alpha.base,
      "/api/admin/shared-channels",
      alpha.owner.token,
    );
    expect(list.data.links.map((l) => [l.state, l.peerName, l.channelId])).toEqual([
      ["active", "Beta Labs", alphaChannel.id],
    ]);
  });

  it("is for owners and admins, needs a public address, and only channels", async () => {
    const channel = await makeChannel(alpha, "launch");
    const asMember = await call(
      alpha.base,
      "/api/admin/shared-channels",
      alpha.member.token,
      "POST",
      {
        channelId: channel.id,
      },
    );
    expect(asMember.status).toBe(403);

    alpha.server.setPublicUrl(null);
    const noAddress = await shareCode(alpha, channel.id);
    expect([noAddress.status, noAddress.data.error]).toEqual([409, "no_public_url"]);
    alpha.server.setPublicUrl(alpha.base);

    const dm = (
      await call<{ channel: Channel }>(alpha.base, "/api/channels", alpha.owner.token, "POST", {
        type: "dm",
        memberIds: [alpha.member.id],
      })
    ).data.channel;
    expect((await shareCode(alpha, dm.id)).data.error).toBe("not_shareable");

    const first = await shareCode(alpha, channel.id);
    expect((await accept(beta, first.data.code, "copy")).status).toBe(201);
    expect((await shareCode(alpha, channel.id)).data.error).toBe("already_shared");
  });

  it("keeps out requests not signed with the link's secret", async () => {
    const { betaLink } = await pair();
    const alphaLink = alpha.server.store.sharing.list()[0]!;
    const path = `/api/federation/v1/links/${alphaLink.id}/events`;
    const body = JSON.stringify({ from: 1, events: [{ type: "deleted", id: "x" }] });
    const forged = await call(alpha.base, path, null, "POST", body, {
      ...signRequest("0".repeat(64), "POST", path, body),
    });
    expect([forged.status, forged.data.error]).toEqual([401, "bad_signature"]);

    const stale = await call(alpha.base, path, null, "POST", body, {
      ...signRequest(alphaLink.secret!, "POST", path, body, Date.now() - 10 * 60_000),
    });
    expect(stale.status).toBe(401);
    expect(betaLink.state).toBe("active");
  });
});

describe("what goes across", () => {
  it("carries messages, mentions, threads, reactions, edits and deletes both ways", async () => {
    const { alphaChannel, betaChannel } = await pair();
    await expect.poll(() => remotePeople(alpha).length).toBe(1);
    const ninaOnAlpha = remotePeople(alpha)[0]!;

    const sent = await post(alpha, alpha.member.token, alphaChannel.id, {
      text: `Hello <@${ninaOnAlpha.id}>, see *this*`,
    });
    expect(sent.status).toBe(201);
    await expect.poll(() => messagesIn(beta, betaChannel.id).length).toBe(1);
    const arrived = messagesIn(beta, betaChannel.id)[0]!;
    const samOnBeta = remotePeople(beta).find((u) => u.handle === "sam.alpha")!;
    expect(arrived.userId).toBe(samOnBeta.id);
    expect(arrived.text).toBe(`Hello <@${beta.owner.id}>, see *this*`);

    // Nina answers in a thread on beta; it lands in the same thread on alpha.
    const reply = await post(beta, beta.owner.token, betaChannel.id, {
      text: `Thanks <@${samOnBeta.id}>`,
      threadRootId: arrived.id,
    });
    expect(reply.status).toBe(201);
    await expect
      .poll(() => alpha.server.store.threads.replyIds(sent.data.message.id).length)
      .toBe(1);
    const replyOnAlpha = alpha.server.store.messages.get(
      alpha.server.store.threads.replyIds(sent.data.message.id)[0]!,
    )!;
    expect(replyOnAlpha.userId).toBe(ninaOnAlpha.id);
    expect(replyOnAlpha.text).toBe(`Thanks <@${alpha.member.id}>`);

    // Sam reacts to Nina's reply on alpha.
    await call(
      alpha.base,
      `/api/messages/${replyOnAlpha.id}/reactions/${encodeURIComponent("tada")}`,
      alpha.member.token,
      "PUT",
    );
    await expect
      .poll(() => beta.server.store.messages.get(reply.data.message.id)!.reactions)
      .toEqual([{ emoji: "tada", userIds: [samOnBeta.id] }]);

    // Sam edits the first message; Nina deletes her reply.
    const edited = await call(
      alpha.base,
      `/api/messages/${sent.data.message.id}`,
      alpha.member.token,
      "PATCH",
      {
        text: "Hello again",
        expectedText: sent.data.message.text,
      },
    );
    expect(edited.status).toBe(200);
    await expect.poll(() => beta.server.store.messages.get(arrived.id)!.text).toBe("Hello again");
    await call(beta.base, `/api/messages/${reply.data.message.id}`, beta.owner.token, "DELETE");
    await expect.poll(() => alpha.server.store.messages.get(replyOnAlpha.id)).toBeNull();
  });

  it("does not send back what came from the other side, nor a copy's own removals", async () => {
    const { alphaChannel, betaChannel } = await pair();
    const sent = await post(alpha, alpha.member.token, alphaChannel.id, { text: "one" });
    await expect.poll(() => messagesIn(beta, betaChannel.id).length).toBe(1);
    // Beta's owner removes alpha's message from beta's copy: alpha keeps it.
    const copy = messagesIn(beta, betaChannel.id)[0]!;
    expect(
      (await call(beta.base, `/api/messages/${copy.id}`, beta.owner.token, "DELETE")).status,
    ).toBe(200);
    await beta.server.flushSharing();
    await alpha.server.flushSharing();
    expect(alpha.server.store.messages.get(sent.data.message.id)).not.toBeNull();
    expect(beta.server.store.sharing.waiting(beta.server.store.sharing.list()[0]!.id)).toBe(0);
  });

  it("holds changes while the other server is away, then sends them in order", async () => {
    const { alphaChannel, betaChannel } = await pair();
    await expect.poll(() => remotePeople(alpha).length).toBe(1);
    const link = alpha.server.store.sharing.list()[0]!;
    alpha.server.store.db
      .prepare("UPDATE shared_links SET peer_url = 'http://127.0.0.1:9' WHERE id = ?")
      .run(link.id);
    for (const text of ["first", "second", "third"])
      await post(alpha, alpha.member.token, alphaChannel.id, { text });
    await alpha.server.flushSharing();
    await expect.poll(() => alpha.server.store.sharing.get(link.id)!.last_error).toBeTruthy();
    expect(alpha.server.store.sharing.waiting(link.id)).toBe(6);
    expect(messagesIn(beta, betaChannel.id)).toEqual([]);

    // Whoever runs alpha sees it in the status and the metrics, by counts alone.
    const keepingUp = async () => {
      const { data } = await call<WorkspaceStatus>(
        alpha.base,
        "/api/admin/status",
        alpha.owner.token,
      );
      const { data: metrics } = await call<string>(alpha.base, "/metrics", METRICS_TOKEN);
      return {
        shared: data.sharedChannels,
        background: data.backgroundFailures,
        metrics: String(metrics)
          .split("\n")
          .filter((line) => /^ownbase_(shared|background)/.test(line)),
      };
    };
    const { attempts } = alpha.server.store.sharing.get(link.id)!;
    expect(await keepingUp()).toEqual({
      shared: { active: 1, failing: 1, waiting: 6, oldestWaitingAt: expect.any(Number) },
      background: [{ queue: "shared channels", since: expect.any(Number), failures: attempts }],
      metrics: [
        "ownbase_shared_channels 1",
        "ownbase_shared_channels_failing 1",
        "ownbase_shared_channel_changes_waiting 6",
        "ownbase_background_queues_failing 1",
      ],
    });

    alpha.server.store.db
      .prepare("UPDATE shared_links SET peer_url = ?, next_attempt_at = NULL WHERE id = ?")
      .run(alpha.base.replace(String(alpha.server.port), String(beta.server.port)), link.id);
    await alpha.server.flushSharing();
    await expect
      .poll(() => messagesIn(beta, betaChannel.id).map((m) => m.text))
      .toEqual(["first", "second", "third"]);
    const after = alpha.server.store.sharing.get(link.id)!;
    expect(after.last_error).toBeNull();
    expect(alpha.server.store.sharing.waiting(link.id)).toBe(0);
    expect(await keepingUp()).toMatchObject({
      shared: { active: 1, failing: 0, waiting: 0, oldestWaitingAt: null },
      background: [],
    });
  });
});

describe("files and pictures", () => {
  it("copies a message's files and its author's picture to the other side", async () => {
    const { alphaChannel, betaChannel } = await pair();
    const picture = png(16, 16);
    const set = await fetch(`${alpha.base}/api/me/avatar`, {
      method: "PUT",
      headers: { authorization: `Bearer ${alpha.member.token}`, "content-type": "image/png" },
      body: picture,
    });
    expect(set.status).toBe(200);

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([1, 2, 3, 4, 5])]), "notes.bin");
    const uploaded = await fetch(`${alpha.base}/api/channels/${alphaChannel.id}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${alpha.member.token}` },
      body: form,
    });
    const { file } = (await uploaded.json()) as { file: { id: string } };
    expect(
      (await post(alpha, alpha.member.token, alphaChannel.id, { text: "", fileIds: [file.id] }))
        .status,
    ).toBe(201);

    await expect.poll(() => messagesIn(beta, betaChannel.id).length).toBe(1);
    const copy = messagesIn(beta, betaChannel.id)[0]!;
    expect(copy.files.map((f) => [f.name, f.size])).toEqual([["notes.bin", 5]]);
    const download = await fetch(`${beta.base}/api/files/${copy.files[0]!.id}`, {
      headers: { authorization: `Bearer ${beta.owner.token}` },
    });
    expect(Buffer.from(await download.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4, 5]));

    const sam = () => remotePeople(beta).find((u) => u.handle === "sam.alpha")!;
    await expect.poll(() => sam().avatarVersion).toBeTruthy();
    expect(Buffer.from(beta.server.store.people.avatar(sam().id)!.bytes)).toEqual(picture);
  });

  /** Uploads `bytes` on alpha as its member, into `channelId`, unsent. */
  const uploadOnAlpha = async (channelId: string, bytes: Buffer, name: string) => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)]), name);
    const uploaded = await fetch(`${alpha.base}/api/channels/${channelId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${alpha.member.token}` },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    return ((await uploaded.json()) as { file: { id: string } }).file.id;
  };
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  /** The blobs in a side's files folder that no file row names: none, after a failed copy. */
  const strayBlobs = (side: Side) => {
    const known = side.server.store.files.blobSizes();
    return readdirSync(join(side.dataDir, "files")).filter((name) => !known.has(name));
  };

  it("copies a large file across whole, written as it comes", async () => {
    const { alphaChannel, betaChannel } = await pair();
    const bytes = Buffer.alloc(24 * 1024 * 1024);
    for (let i = 0; i < bytes.length; i += 4096) bytes.writeUInt32BE(i, i);
    const fileId = await uploadOnAlpha(alphaChannel.id, bytes, "big.bin");
    expect(
      (await post(alpha, alpha.member.token, alphaChannel.id, { text: "", fileIds: [fileId] }))
        .status,
    ).toBe(201);
    await expect.poll(() => messagesIn(beta, betaChannel.id).length, { timeout: 20_000 }).toBe(1);
    const copy = messagesIn(beta, betaChannel.id)[0]!;
    expect(copy.files.map((f) => [f.name, f.size])).toEqual([["big.bin", bytes.length]]);
    const download = await fetch(`${beta.base}/api/files/${copy.files[0]!.id}`, {
      headers: { authorization: `Bearer ${beta.owner.token}` },
    });
    expect(sha(Buffer.from(await download.arrayBuffer()))).toBe(sha(bytes));
    expect(strayBlobs(beta)).toEqual([]);
  });

  /**
   * Sends beta, as alpha would, a message by alpha's member carrying one of
   * alpha's files said to be `size` bytes long, whatever it really is.
   */
  async function forgeFileMessage(betaChannelId: string, fileId: string, size: number) {
    const link = beta.server.store.sharing.list()[0]!;
    const path = `/api/federation/v1/links/${link.id}/events`;
    const message = {
      id: ulid(),
      userId: alpha.member.id,
      text: "",
      threadRootId: null,
      broadcast: false,
      files: [
        {
          id: fileId,
          name: "said.bin",
          mime: "application/octet-stream",
          size,
          width: null,
          height: null,
        },
      ],
      createdAt: Date.now(),
    };
    const body = JSON.stringify({
      from: link.received_upto + 1,
      events: [{ type: "message", message }],
    });
    const before = messagesIn(beta, betaChannelId).length;
    const sent = await fetch(`${beta.base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...signRequest(link.secret!, "POST", path, body),
      },
      body,
    });
    expect(sent.status).toBe(200);
    await expect.poll(() => messagesIn(beta, betaChannelId).length).toBe(before + 1);
    return messagesIn(beta, betaChannelId).at(-1)!;
  }

  it("cuts off a file that comes longer or shorter than said, or not at all, keeping nothing", async () => {
    const { alphaChannel, betaChannel } = await pair();
    // Beta knows alpha's member once one message has come.
    await post(alpha, alpha.member.token, alphaChannel.id, { text: "hello" });
    await expect.poll(() => messagesIn(beta, betaChannel.id).length).toBe(1);
    const bytes = Buffer.alloc(4 * 1024 * 1024, 9);
    const fileId = await uploadOnAlpha(alphaChannel.id, bytes, "real.bin");
    const usedBytes = async () =>
      (await call<{ usedBytes: number }>(beta.base, "/api/storage", beta.owner.token)).data
        .usedBytes;
    const used = await usedBytes();

    for (const [id, said] of [
      [fileId, 1024],
      [fileId, bytes.length + 1024],
      // Refused before any bytes come.
      [ulid(), 1024],
    ] as const) {
      const copy = await forgeFileMessage(betaChannel.id, id, said);
      expect(copy.files).toEqual([]);
      expect(copy.text).toBe("_A file that could not be copied here._");
      expect(strayBlobs(beta)).toEqual([]);
      expect(await usedBytes()).toBe(used);
    }
  });

  it("sends a few files at once to one link, and tells it to wait past that", async () => {
    const { alphaChannel } = await pair();
    const bytes = Buffer.alloc(24 * 1024 * 1024, 5);
    const fileId = await uploadOnAlpha(alphaChannel.id, bytes, "big.bin");
    const link = alpha.server.store.sharing.list()[0]!;
    const path = `/api/federation/v1/links/${link.id}/files/${fileId}`;
    const ask = (signal?: AbortSignal) =>
      fetch(`${alpha.base}${path}`, {
        headers: signRequest(link.secret!, "GET", path, ""),
        ...(signal ? { signal } : {}),
      });
    // Four answers started and left unread: each waits on the reader, not in memory.
    const stop = new AbortController();
    const open = await Promise.all([1, 2, 3, 4].map(() => ask(stop.signal)));
    for (const res of open) {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-length")).toBe(String(bytes.length));
    }
    const fifth = await ask();
    expect(fifth.status).toBe(429);
    await fifth.arrayBuffer();
    // Given up by the other side: their turns come back.
    stop.abort();
    await expect
      .poll(async () => {
        const res = await ask();
        const status = res.status;
        await res.body?.cancel();
        return status;
      })
      .toBe(200);
  });

  it("keeps out files of the other channel and of people who are not ours", async () => {
    await pair();
    const link = alpha.server.store.sharing.list()[0]!;
    const path = `/api/federation/v1/links/${link.id}/files/nothing`;
    const missing = await call(
      alpha.base,
      path,
      null,
      "GET",
      undefined,
      signRequest(link.secret!, "GET", path, ""),
    );
    expect([missing.status, missing.data.error]).toEqual([404, "file_not_found"]);
    const unsigned = await call(alpha.base, path, null);
    expect(unsigned.status).toBe(401);
  });
});

describe("people from the other workspace", () => {
  it("are only in the shared channel: no DMs, invites, groups or account changes", async () => {
    const { betaChannel } = await pair();
    const sam = remotePeople(beta).find((u) => u.handle === "sam.alpha")!;
    const as = (path: string, method: string, body?: unknown) =>
      call(beta.base, path, beta.owner.token, method, body);

    expect(
      (await as("/api/channels", "POST", { type: "dm", memberIds: [sam.id] })).data.error,
    ).toBe("remote_person");
    const other = (
      await call<{ channel: Channel }>(beta.base, "/api/channels", beta.owner.token, "POST", {
        type: "public",
        name: "elsewhere",
      })
    ).data.channel;
    expect(other.memberIds ?? []).not.toContain(sam.id);
    expect(beta.server.store.channels.isMember(other.id, sam.id)).toBe(false);
    expect(
      (await as(`/api/channels/${other.id}/invite-member`, "POST", { userId: sam.id })).data.error,
    ).toBe("remote_person");
    expect(
      (await as(`/api/channels/${betaChannel.id}/members/${sam.id}`, "DELETE")).data.error,
    ).toBe("remote_person");
    expect((await as(`/api/admin/users/${sam.id}`, "PATCH", { role: "admin" })).data.error).toBe(
      "remote_person",
    );
    expect(
      (await as("/api/admin/groups", "POST", { handle: "crew", name: "Crew", memberIds: [sam.id] }))
        .data.error,
    ).toBe("invalid_group_member");
    // And they never sign in.
    const signIn = await call(beta.base, "/api/auth/login", null, "POST", {
      handle: sam.handle,
      password: "",
    });
    expect(signIn.status).toBeGreaterThanOrEqual(400);
  });
});

describe("stopping", () => {
  it("ends both sides, which keep what they have", async () => {
    const { alphaChannel, betaChannel, betaLink } = await pair();
    await post(alpha, alpha.member.token, alphaChannel.id, { text: "kept" });
    await expect.poll(() => messagesIn(beta, betaChannel.id).length).toBe(1);

    const stopped = await call<{ link: SharedChannelLink }>(
      beta.base,
      `/api/admin/shared-channels/${betaLink.id}`,
      beta.owner.token,
      "DELETE",
    );
    expect(stopped.data.link.state).toBe("ended");
    expect(beta.server.store.channels.get(betaChannel.id)!.sharing).toEqual({
      workspace: "Alpha Works",
      ended: true,
    });
    await expect
      .poll(() => alpha.server.store.channels.get(alphaChannel.id)!.sharing)
      .toEqual({ workspace: "Beta Labs", ended: true });

    await post(alpha, alpha.member.token, alphaChannel.id, { text: "not sent" });
    await alpha.server.flushSharing();
    expect(messagesIn(beta, betaChannel.id).map((m) => m.text)).toEqual(["kept"]);

    // Each side's record says who did what.
    const record = (side: Side) =>
      side.server.store.audit
        .list({ limit: 20 })
        .filter((e) => e.action.startsWith("channel.share"))
        .map((e) => [e.action, e.actorId, e.details]);
    expect(record(alpha)).toEqual([
      ["channel.share_stopped", null, { name: "launch", workspace: "Beta Labs", by: "peer" }],
      ["channel.share_code_made", alpha.owner.id, { name: "launch" }],
    ]);
    expect(record(beta)).toEqual([
      ["channel.share_stopped", beta.owner.id, { name: "alpha-launch", workspace: "Alpha Works" }],
      ["channel.share_joined", beta.owner.id, { name: "alpha-launch", workspace: "Alpha Works" }],
    ]);
  });
});
