import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * A picture's preview (O22): the sending device makes it and the server keeps
 * it beside the picture. It is served only as the picture's, to whoever can
 * open the picture, and goes when the picture goes.
 */
let server: WorkspaceServer;
let directory: string;
let base: string;

async function request(path: string, token?: string, method = "GET", body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as any };
}

async function register(handle: string) {
  const { data } = await request("/api/auth/register", undefined, "POST", {
    handle,
    displayName: handle,
    password: "password123",
  });
  return { token: data.token as string, id: data.user.id as string };
}

async function post(path: string, token: string, bytes: Uint8Array, type: string, name: string) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  const res = await fetch(base + path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: res.status, data: (await res.json()) as any };
}

/** The first bytes of a PNG of this size: all the server ever reads of one. */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

const fetchPreview = async (fileId: string, token: string) => {
  const res = await fetch(`${base}/api/files/${fileId}/preview`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    size: (await res.arrayBuffer()).byteLength,
  };
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "ownbase-previews-"));
  server = await createWorkspaceServer({
    dataDir: directory,
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  await server.stop();
  rmSync(directory, { recursive: true, force: true });
});

describe("picture previews (O22)", () => {
  it("serves a preview only as its picture, to whoever can open the picture", async () => {
    const owner = await register("owner");
    const member = await register("member");
    const outsider = await register("outsider");
    const room = await request("/api/channels", owner.token, "POST", {
      type: "private",
      name: "photos",
      memberIds: [member.id],
    });
    const roomId = room.data.channel.id as string;
    const photo = await post(
      `/api/channels/${roomId}/files`,
      owner.token,
      pngHeader(4032, 3024),
      "image/png",
      "beach.png",
    );
    const pictureId = photo.data.file.id as string;

    // Only the picture's uploader gives it one, and only a picture of the preview's size.
    const small = pngHeader(760, 570);
    const previewPath = `/api/files/${pictureId}/preview`;
    expect((await post(previewPath, member.token, small, "image/png", "p.png")).status).toBe(404);
    expect(
      (await post(previewPath, owner.token, pngHeader(1600, 1200), "image/png", "p.png")).status,
    ).toBe(400);
    const added = await post(previewPath, owner.token, small, "image/webp", "p.webp");
    expect(added.status).toBe(201);
    const preview = added.data.file.preview as { id: string; width: number; height: number };
    expect(preview).toMatchObject({ width: 760, height: 570 });
    expect((await post(previewPath, owner.token, small, "image/png", "p.png")).status).toBe(404);

    const sent = await request(`/api/channels/${roomId}/messages`, owner.token, "POST", {
      text: "the beach",
      fileIds: [pictureId],
    });
    expect(sent.data.message.files[0].preview).toEqual(preview);
    // A preview is no file of its own to send.
    expect(
      (
        await request(`/api/channels/${roomId}/messages`, owner.token, "POST", {
          text: "again",
          fileIds: [preview.id],
        })
      ).status,
    ).not.toBe(201);

    // The type is the one its bytes say, not the one it was sent as.
    expect(await fetchPreview(pictureId, member.token)).toEqual({
      status: 200,
      type: "image/png",
      size: small.byteLength,
    });
    expect((await fetchPreview(pictureId, outsider.token)).status).toBe(404);
    // Never by its own id: only through the picture's check.
    const direct = await fetch(`${base}/api/files/${preview.id}`, {
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(direct.status).toBe(404);
    expect(
      (await request(`/api/files/${preview.id}/download-token`, member.token, "POST")).status,
    ).toBe(404);

    await request(`/api/channels/${roomId}/members/${member.id}`, owner.token, "DELETE");
    expect((await fetchPreview(pictureId, member.token)).status).toBe(404);
  });

  it("goes with its picture, row and blob", async () => {
    const owner = await register("owner");
    const general = server.store.channels.byName("general")!.id;
    const photo = await post(
      `/api/channels/${general}/files`,
      owner.token,
      pngHeader(4032, 3024),
      "image/png",
      "beach.png",
    );
    const pictureId = photo.data.file.id as string;
    const added = await post(
      `/api/files/${pictureId}/preview`,
      owner.token,
      pngHeader(760, 570),
      "image/png",
      "p.png",
    );
    const previewId = added.data.file.preview.id as string;
    const sent = await request(`/api/channels/${general}/messages`, owner.token, "POST", {
      text: "the beach",
      fileIds: [pictureId],
    });
    expect(existsSync(join(directory, "files", previewId))).toBe(true);

    expect(
      (await request(`/api/messages/${sent.data.message.id}`, owner.token, "DELETE")).status,
    ).toBe(200);
    await server.flushFileDeletions();
    expect(server.store.files.get(previewId)).toBeNull();
    expect(existsSync(join(directory, "files", pictureId))).toBe(false);
    expect(existsSync(join(directory, "files", previewId))).toBe(false);
    expect(server.store.files.pendingDeletions()).toEqual([]);
  });
});
