import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  VOICE_MAX_MS,
  VOICE_WAVEFORM_POINTS,
  type FileMeta,
  type SharedFile,
  type VoiceNote,
} from "@ownbase/protocol";
import { readZipEntries, readZipEntry } from "../src/backups/zip.js";
import { exportWorkspace } from "../src/import/slackExport.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * Voice messages (K20): an audio upload marked with its length and waveform,
 * kept with the file and given back wherever the file is.
 */
let server: WorkspaceServer | undefined;
let root: string;
let dataDir: string;
let base: string;
let owner: { token: string; id: string };
let general: string;

const waveform = Array.from({ length: VOICE_WAVEFORM_POINTS }, (_, i) => (i * 7) % 101);
const voice: VoiceNote = { durationMs: 20_000, waveform };

async function request(path: string, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      authorization: `Bearer ${owner.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as any };
}

async function upload(name: string, type: string, voiceField?: string) {
  const form = new FormData();
  if (voiceField !== undefined) form.append("voice", voiceField);
  form.append("file", new Blob([new Uint8Array([26, 69, 223, 163, 1, 2, 3])], { type }), name);
  const response = await fetch(`${base}/api/channels/${general}/files`, {
    method: "POST",
    headers: { authorization: `Bearer ${owner.token}` },
    body: form,
  });
  return { status: response.status, body: (await response.json()) as any };
}

let nonce = 0;
async function send(fileId: string) {
  const sent = await request(`/api/channels/${general}/messages`, {
    text: "",
    nonce: `v-${++nonce}`,
    fileIds: [fileId],
  });
  expect(sent.status, JSON.stringify(sent.body)).toBe(201);
  return sent.body.message as { id: string; files: FileMeta[] };
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ownbase-voice-"));
  dataDir = join(root, "data");
  server = await createWorkspaceServer({
    dataDir,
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
  const body = (await made.json()) as any;
  owner = { token: body.token, id: body.user.id };
  general = server.store.channels.byName("general")!.id;
});

afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe("voice messages", () => {
  it("keep their length and waveform with the file, in history and in Files under Audio", async () => {
    const uploaded = await upload("Voice message.webm", "audio/webm", JSON.stringify(voice));
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    expect(uploaded.body.file.voice).toEqual(voice);
    const message = await send(uploaded.body.file.id);
    expect(message.files[0]!.voice).toEqual(voice);

    const history = await request(`/api/channels/${general}/messages`, undefined, "GET");
    const kept = (history.body.messages as { id: string; files: FileMeta[] }[]).find(
      (m) => m.id === message.id,
    )!;
    expect(kept.files[0]!.voice).toEqual(voice);

    const audio = await request("/api/files?kind=audio", undefined, "GET");
    expect(audio.status).toBe(200);
    expect((audio.body.files as SharedFile[]).map((f) => [f.file.name, f.file.voice])).toEqual([
      ["Voice message.webm", voice],
    ]);
    const other = await request("/api/files?kind=other", undefined, "GET");
    expect(other.body.files).toEqual([]);
  });

  it("fit the upload's field limit at their longest and loudest", async () => {
    const largest: VoiceNote = {
      durationMs: VOICE_MAX_MS,
      waveform: Array.from({ length: VOICE_WAVEFORM_POINTS }, () => 100),
    };
    const uploaded = await upload("Voice message.webm", "audio/webm", JSON.stringify(largest));
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(201);
    expect(uploaded.body.file.voice).toEqual(largest);
  });

  it("leave other files as they were, with no voice at all", async () => {
    const plain = await upload("song.mp3", "audio/mpeg");
    expect(plain.status).toBe(201);
    expect(plain.body.file).not.toHaveProperty("voice");
    const message = await send(plain.body.file.id);
    expect(message.files[0]).not.toHaveProperty("voice");
  });

  it("refuse a voice field that is not a length and a whole waveform, or on a file that is not sound", async () => {
    const wrong = [
      "not json",
      JSON.stringify({ durationMs: 20_000 }),
      JSON.stringify({ durationMs: 0, waveform }),
      JSON.stringify({ durationMs: VOICE_MAX_MS + 1, waveform }),
      JSON.stringify({ durationMs: 20_000, waveform: waveform.slice(1) }),
      JSON.stringify({ durationMs: 20_000, waveform: [...waveform.slice(1), 101] }),
      JSON.stringify({ ...voice, transcript: "hello" }),
    ];
    for (const field of wrong) {
      const refused = await upload("Voice message.webm", "audio/webm", field);
      expect(refused.status, field).toBe(400);
      expect(refused.body.error, field).toBe("invalid_voice");
    }
    const picture = await upload("photo.png", "image/png", JSON.stringify(voice));
    expect(picture.status).toBe(400);
    expect(picture.body.error).toBe("invalid_voice");
    const listed = await request("/api/files", undefined, "GET");
    expect(listed.body.files).toEqual([]);
  });

  it("go into an export as their file", async () => {
    const uploaded = await upload("Voice message.webm", "audio/webm", JSON.stringify(voice));
    await send(uploaded.body.file.id);
    await server!.stop();
    server = undefined;
    const zip = join(root, "export.zip");
    const written = await exportWorkspace({ dataDir, to: zip });
    expect(written.files).toBe(1);
    const entries = await readZipEntries(zip);
    const file = entries.find(
      (e) => e.name === `files/${uploaded.body.file.id}/Voice message.webm`,
    );
    expect(file, entries.map((e) => e.name).join("\n")).toBeDefined();
    expect([...(await readZipEntry(zip, file!))]).toEqual([26, 69, 223, 163, 1, 2, 3]);
  });
});
