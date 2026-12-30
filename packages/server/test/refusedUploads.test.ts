import { afterEach, describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import type { ServerOptions } from "../src/options.js";
import type { WorkspaceServer } from "../src/server.js";
import { register, removeDir, request, startServer, tempDir } from "./harness.js";

/**
 * An upload refused part way. A browser reads the answer only once the whole
 * file has gone, so the rest of the file has to be taken off the line, on the
 * terms any other body is.
 */
const BOUNDARY = "refused";
const MB = 1024 * 1024;
/** More than the connection holds by itself, so it goes only if the server reads it. */
const LARGE = 32 * MB;

let server: WorkspaceServer | undefined;
let dataDir: string;
let base: string;
let token: string;
let channelId: string;

async function start(options: Partial<ServerOptions>) {
  dataDir = tempDir("refused");
  ({ server, base } = await startServer({ dataDir, ...options }));
  ({ token } = await register(base, "owner"));
  channelId = server.store.channels.byName("general")!.id;
}

afterEach(async () => {
  await server?.stop();
  server = undefined;
  removeDir(dataDir);
});

/** The start of an upload's request and the end of its body, around `fileBytes` of file. */
function uploadParts(path: string, fileBytes: number, fields = "") {
  const head =
    `${fields}--${BOUNDARY}\r\ncontent-disposition: form-data; name="file"; filename="a.webm"\r\n` +
    `content-type: audio/webm\r\n\r\n`;
  const tail = `\r\n--${BOUNDARY}--\r\n`;
  const start =
    `POST ${path} HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${token}\r\n` +
    `content-type: multipart/form-data; boundary=${BOUNDARY}\r\n` +
    `content-length: ${head.length + fileBytes + tail.length}\r\n\r\n${head}`;
  return { start, tail };
}

/**
 * Uploads as a browser does, reading nothing until everything has gone, then
 * asks for the storage used on the same connection. Resolves with both answers.
 */
function uploadThenAsk(path: string, fields?: string) {
  const { start: opening, tail } = uploadParts(path, LARGE, fields);
  return new Promise<string>((resolve, reject) => {
    const socket = connect(Number(new URL(base).port), "127.0.0.1");
    let answers = "";
    socket.on("error", reject);
    socket.on("close", () => resolve(answers));
    socket.write(opening);
    socket.write(Buffer.alloc(LARGE, 7));
    socket.write(tail, () => {
      socket.on("data", (chunk) => (answers += chunk.toString()));
      socket.write(
        `GET /api/storage HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer ${token}\r\n` +
          `connection: close\r\n\r\n`,
      );
    });
  });
}

/** Both answers' statuses, the refusal's code, and the bytes then counted as used. */
const readAnswers = (answers: string) => ({
  statuses: [...answers.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(([, status]) => Number(status)),
  error: /"error":"([a-z_]+)"/.exec(answers)?.[1],
  usedBytes: Number(/"usedBytes":(\d+)/.exec(answers)?.[1]),
});

const voiceField =
  `--${BOUNDARY}\r\ncontent-disposition: form-data; name="voice"\r\n\r\n` + `not a voice note\r\n`;

describe("an upload refused part way", () => {
  it("is answered once it has all been sent, keeps nothing, and leaves the connection usable", async () => {
    await start({ maxStorageBytes: MB });
    const files = `/api/channels/${channelId}/files`;
    // No room, and a field that is wrong, which is refused with the file still untouched.
    expect(readAnswers(await uploadThenAsk(files))).toEqual({
      statuses: [507, 200],
      error: "storage_quota_exceeded",
      usedBytes: 0,
    });
    expect(readAnswers(await uploadThenAsk(files, voiceField))).toEqual({
      statuses: [400, 200],
      error: "invalid_voice",
      usedBytes: 0,
    });
    expect(readdirSync(join(dataDir, "files"))).toEqual([]);
  });

  it("is answered the same way when it is a picture's preview", async () => {
    await start({});
    const form = new FormData();
    form.append("file", new Blob([Buffer.alloc(100)], { type: "image/png" }), "photo.png");
    const sent = await fetch(`${base}/api/channels/${channelId}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    const { file } = (await sent.json()) as { file: { id: string } };
    expect(readAnswers(await uploadThenAsk(`/api/files/${file.id}/preview`))).toEqual({
      statuses: [413, 200],
      error: "file_too_large",
      usedBytes: 100,
    });
    expect(readdirSync(join(dataDir, "files"))).toEqual([file.id]);
  });

  it("is still cut off when the rest of it comes too slowly", async () => {
    // The idle limit is left at two minutes, so only the request limit can end it.
    await start({ maxStorageBytes: 1, httpTimeouts: { requestMs: 1_500 } });
    const { start: opening } = uploadParts(`/api/channels/${channelId}/files`, LARGE);
    const startedAt = Date.now();
    const answers = await new Promise<string>((resolve) => {
      const socket = connect(Number(new URL(base).port), "127.0.0.1");
      let seen = "";
      socket.write(opening);
      const timer = setInterval(() => socket.write(Buffer.alloc(64, 7)), 100);
      socket.on("data", (chunk) => (seen += chunk.toString()));
      socket.on("error", () => {});
      socket.on("close", () => {
        clearInterval(timer);
        resolve(seen);
      });
    });
    expect(answers).toContain("HTTP/1.1 507");
    // Not before the limit, which would be something else ending it, and far from the many hours it would take.
    expect(Date.now() - startedAt).toBeGreaterThan(1_400);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    // The server itself is untouched by it.
    expect((await request(base, "/api/storage", { method: "GET", token })).body.usedBytes).toBe(0);
  });
});
