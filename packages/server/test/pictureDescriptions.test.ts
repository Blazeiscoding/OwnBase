import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PICTURE_DESCRIPTION_MAX, type FileMeta, type SharedFile } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * A picture's description: what it shows, in its sender's words, sent with
 * the upload and given back wherever the file is, for screen readers.
 */
let server: WorkspaceServer | undefined;
let root: string;
let base: string;
let token: string;
let general: string;

/** A one-pixel PNG, so the server can measure it. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function request(path: string, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function upload(name: string, type: string, description?: string) {
  const form = new FormData();
  if (description !== undefined) form.append("description", description);
  form.append(
    "file",
    new Blob([type === "image/png" ? PNG : Buffer.from("notes")], { type }),
    name,
  );
  const response = await fetch(`${base}/api/channels/${general}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  return { status: response.status, body: (await response.json()) as any };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ownbase-describe-"));
  server = await createWorkspaceServer({
    dataDir: join(root, "data"),
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  const made = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
  });
  token = ((await made.json()) as any).token;
  general = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe("picture descriptions", () => {
  it("keep a picture's description with the file, in history and in Files", async () => {
    const uploaded = await upload(
      "IMG_2034.png",
      "image/png",
      "  The launch plan on a whiteboard ",
    );
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    expect(uploaded.body.file.description).toBe("The launch plan on a whiteboard");
    expect(uploaded.body.file.width).toBe(1);

    const sent = await request(`/api/channels/${general}/messages`, {
      text: "",
      nonce: "describe-1",
      fileIds: [uploaded.body.file.id],
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body.message.files[0].description).toBe("The launch plan on a whiteboard");

    const history = await request(`/api/channels/${general}/messages`, undefined, "GET");
    const kept = (history.body.messages as { files: FileMeta[] }[]).find((m) => m.files.length);
    expect(kept!.files[0]!.description).toBe("The launch plan on a whiteboard");

    const files = await request("/api/files", undefined, "GET");
    expect((files.body.files as SharedFile[]).map((f) => f.file.description)).toEqual([
      "The launch plan on a whiteboard",
    ]);
  });

  it("leave a picture without one when none, or only spaces, was given", async () => {
    for (const description of [undefined, "   "]) {
      const uploaded = await upload("photo.png", "image/png", description);
      expect(uploaded.status).toBe(201);
      expect(uploaded.body.file).not.toHaveProperty("description");
    }
  });

  it("refuse a description on a file that is no picture, or one too long", async () => {
    const notes = await upload("notes.txt", "text/plain", "My notes");
    expect(notes.status).toBe(400);
    expect(notes.body.error).toBe("invalid_description");
    const long = await upload("photo.png", "image/png", "a".repeat(PICTURE_DESCRIPTION_MAX + 1));
    expect(long.status).toBe(400);
    expect(long.body.error).toBe("invalid_description");
    const longest = await upload("photo.png", "image/png", "a".repeat(PICTURE_DESCRIPTION_MAX));
    expect(longest.status).toBe(201);
  });
});
