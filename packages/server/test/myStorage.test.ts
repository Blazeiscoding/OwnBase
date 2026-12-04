import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MyStorageUsage } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Storage where it belongs (F13): each person sees their own uploads, and
 * only the owner and admins see the whole workspace's numbers.
 */
let server: WorkspaceServer;
let dataDir: string;
let base: string;
type Account = { token: string; id: string };
let ana: Account;
let sam: Account;
let lee: Account;

async function call<T = any>(path: string, token: string, method = "GET", body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: (text.startsWith("{") ? JSON.parse(text) : text) as T };
}

async function register(handle: string): Promise<Account> {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
  });
  const made = (await res.json()) as { token: string; user: { id: string } };
  return { token: made.token, id: made.user.id };
}

/** Uploads `bytes` of filler to a conversation and sends it in a message; gives the message id. */
async function share(who: Account, channelId: string, bytes: number, name: string) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(bytes).fill(7)]), name);
  const res = await fetch(`${base}/api/channels/${channelId}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${who.token}` },
    body: form,
  });
  const file = ((await res.json()) as { file: { id: string } }).file;
  const posted = await call(`/api/channels/${channelId}/messages`, who.token, "POST", {
    text: name,
    fileIds: [file.id],
  });
  return posted.data.message.id as string;
}

const mine = (who: Account) => call<MyStorageUsage>("/api/me/storage", who.token);
const general = () => server.store.channels.byName("general")!.id;

async function start(maxStorageBytes?: number) {
  server = await createWorkspaceServer({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
    maxFileSize: 1024 * 1024,
    maxStorageBytes,
  });
  base = `http://127.0.0.1:${server.port}`;
  ana = await register("ana");
  sam = await register("sam");
  lee = await register("lee");
  expect(
    (await call(`/api/admin/users/${lee.id}`, ana.token, "PATCH", { role: "admin" })).status,
  ).toBe(200);
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-my-storage-"));
});

afterEach(async () => {
  await server?.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("your uploads", () => {
  it("count only the asker's own files, the five largest first", async () => {
    await start();
    for (const [n, kb] of [
      [1, 10],
      [2, 30],
      [3, 20],
      [4, 50],
      [5, 40],
      [6, 60],
    ] as const)
      await share(sam, general(), kb * 1024, `sam-${n}.bin`);
    await share(ana, general(), 500 * 1024, "ana.bin");

    const { status, data } = await mine(sam);
    expect(status).toBe(200);
    expect(data.fileCount).toBe(6);
    expect(data.usedBytes).toBe(210 * 1024);
    expect(data.largest.map((f) => f.file.name)).toEqual([
      "sam-6.bin",
      "sam-4.bin",
      "sam-5.bin",
      "sam-2.bin",
      "sam-3.bin",
    ]);
    expect(data.largest[0]).toMatchObject({
      channelId: general(),
      userId: sam.id,
      threadRootId: null,
      file: { size: 60 * 1024 },
    });
    expect(data.maxFileBytes).toBe(1024 * 1024);
    expect(data.workspaceRoom).toBeNull();
    expect((await mine(ana)).data).toMatchObject({ fileCount: 1, usedBytes: 500 * 1024 });
    expect((await mine(lee)).data).toMatchObject({ fileCount: 0, usedBytes: 0, largest: [] });
  });

  it("leave a file out once its message is deleted, or its conversation can't be read", async () => {
    await start();
    const kept = await share(sam, general(), 10 * 1024, "kept.bin");
    const gone = await share(sam, general(), 20 * 1024, "gone.bin");
    const room = await call<{ channel: { id: string } }>("/api/channels", ana.token, "POST", {
      type: "private",
      name: "secret",
      memberIds: [sam.id],
    });
    await share(sam, room.data.channel.id, 30 * 1024, "secret.bin");
    expect((await mine(sam)).data.fileCount).toBe(3);

    expect((await call(`/api/messages/${gone}`, sam.token, "DELETE")).status).toBe(200);
    expect((await mine(sam)).data).toMatchObject({ fileCount: 2, usedBytes: 40 * 1024 });

    // Removed from the private room: still theirs and counted, but not listed.
    expect(
      (await call(`/api/channels/${room.data.channel.id}/members/${sam.id}`, ana.token, "DELETE"))
        .status,
    ).toBe(200);
    const after = (await mine(sam)).data;
    expect(after.fileCount).toBe(2);
    expect(after.largest.map((f) => [f.file.name, f.messageId])).toEqual([["kept.bin", kept]]);
  });

  it("say how much room the workspace has left without its numbers", async () => {
    await start(100 * 1024);
    expect((await mine(sam)).data.workspaceRoom).toBe("plenty");
    await share(ana, general(), 85 * 1024, "big.bin");
    expect((await mine(sam)).data.workspaceRoom).toBe("low");
    await share(ana, general(), 15 * 1024, "rest.bin");
    const full = (await mine(sam)).data;
    expect(full.workspaceRoom).toBe("full");
    expect(Object.keys(full).sort()).toEqual([
      "fileCount",
      "largest",
      "maxFileBytes",
      "usedBytes",
      "workspaceRoom",
    ]);
  });
});

describe("the workspace's storage", () => {
  it("is for the owner and admins, and refused to members with words", async () => {
    await start(100 * 1024);
    expect((await call("/api/storage", ana.token)).status).toBe(200);
    expect((await call("/api/storage", lee.token)).data).toMatchObject({ limitBytes: 100 * 1024 });
    expect(await call("/api/storage", sam.token)).toEqual({
      status: 403,
      data: expect.objectContaining({
        error: "admin_only",
        message: "Only the workspace's owner and admins can do this.",
      }),
    });
  });
});
