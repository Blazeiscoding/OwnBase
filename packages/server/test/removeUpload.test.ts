import { afterEach, beforeEach, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { WorkspaceServer } from "../src/server.js";
import { PNG } from "./accessSeed.js";
import { register, removeDir, request, startServer, tempDir, type Account } from "./harness.js";

/**
 * A file is on the server from the moment it is attached, so removing it from
 * the message deletes it there. Only the one who uploaded it can, and only
 * while no message has it.
 */
let server: WorkspaceServer;
let dataDir: string;
let base: string;
let owner: Account;
let member: Account;
let channelId: string;

beforeEach(async () => {
  dataDir = tempDir("remove-upload");
  ({ server, base } = await startServer({ dataDir }));
  owner = await register(base, "owner");
  member = await register(base, "member");
  channelId = server.store.channels.byName("general")!.id;
});
afterEach(async () => {
  await server.stop();
  removeDir(dataDir);
});

async function upload(path: string, token = member.token): Promise<string> {
  const form = new FormData();
  form.append("file", new Blob([PNG], { type: "image/png" }), "photo.png");
  const res = await fetch(base + path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { file: { id: string } }).file.id;
}
const attach = (token?: string) => upload(`/api/channels/${channelId}/files`, token);
const remove = async (id: string, token = member.token) =>
  (await request(base, `/api/files/${id}`, { method: "DELETE", token })).status;
const stored = () => readdirSync(join(dataDir, "files")).sort();

it("deletes one's own unsent picture with its smaller copy, and frees their room", async () => {
  const photo = await attach();
  await upload(`/api/files/${photo}/preview`);
  expect(stored()).toHaveLength(2);
  expect(await remove(photo)).toBe(200);
  expect(stored()).toEqual([]);
  expect(
    (await request(base, "/api/storage", { method: "GET", token: owner.token })).body,
  ).toMatchObject({
    usedBytes: 0,
  });
  // Gone is gone, and a message cannot take it any more.
  expect(await remove(photo)).toBe(404);
  const send = await request(base, `/api/channels/${channelId}/messages`, {
    token: member.token,
    body: { text: "With it", fileIds: [photo] },
  });
  expect(send.body.error).toBe("invalid_attachments");
});

it("answers 404 and keeps the file for anyone else's, a sent or scheduled one, and a smaller copy", async () => {
  const theirs = await attach();
  // The owner of the workspace too.
  expect(await remove(theirs, owner.token)).toBe(404);

  const sent = await attach();
  const scheduled = await attach();
  await upload(`/api/files/${scheduled}/preview`);
  const post = (path: string, body: object) =>
    request(base, `/api/channels/${channelId}/${path}`, { token: member.token, body });
  expect((await post("messages", { text: "Sent", fileIds: [sent] })).status).toBe(201);
  const later = { text: "Later", sendAt: Date.now() + 3_600_000, fileIds: [scheduled] };
  expect((await post("scheduled", later)).status).toBe(201);

  expect(await remove(sent)).toBe(404);
  expect(await remove(scheduled)).toBe(404);
  const copy = server.store.files.previewFile(scheduled)!.id;
  expect(await remove(copy)).toBe(404);
  expect(await remove("nothing")).toBe(404);
  expect(stored()).toEqual([theirs, sent, scheduled, copy].sort());
});
