import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { createWorkspaceServer, type WorkspaceServer } from "../src/index.js";
import { CONTENT_SECURITY_POLICY } from "../src/securityHeaders.js";
import {
  HASHED_ASSET_CACHE,
  REVALIDATED_CACHE,
  servedWebBuild,
  webCacheControl,
} from "../src/webClient.js";

/**
 * The browser client as the server sends it (REV-13): each text file in the
 * encoding the browser accepts, from copies the build wrote beside it, the
 * hashed files cached for good and the page asked about every time.
 */
const ENTRY = "assets/index-Abc123.js";
const STYLE = "assets/index-Def456.css";
const entry = `export const greeting = ${JSON.stringify("hello ".repeat(400))};\n`;
const style = `body { color: red; }\n`.repeat(80);
const page = `<!doctype html><html><head><script type="module" src="/${ENTRY}"></script></head><body></body></html>`;

interface Raw {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** A request without fetch's own decoding, so the bytes on the wire can be read. */
function get(url: string, headers: Record<string, string> = {}): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }),
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function decoded(res: Raw): string {
  const encoding = res.headers["content-encoding"];
  if (encoding === "br") return brotliDecompressSync(res.body).toString("utf8");
  if (encoding === "gzip") return gunzipSync(res.body).toString("utf8");
  expect(encoding).toBeUndefined();
  return res.body.toString("utf8");
}

describe("which files are cached for good", () => {
  const root = join(tmpdir(), "web");

  it("keeps the build's hashed files, compressed copies included", () => {
    expect(webCacheControl(root, join(root, ENTRY))).toBe(HASHED_ASSET_CACHE);
    expect(webCacheControl(root, join(root, `${ENTRY}.br`))).toBe(HASHED_ASSET_CACHE);
    expect(webCacheControl(`${root}/`, join(root, STYLE))).toBe(HASHED_ASSET_CACHE);
  });
});

describe("which browser client the server says it hands out", () => {
  it("reads the hash of the build's inputs from its build.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-web-build-"));
    try {
      writeFileSync(
        join(dir, "build.json"),
        JSON.stringify({ revision: "abc", inputs: "inputs-1" }),
      );
      expect(servedWebBuild(dir)).toBe("inputs-1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says nothing without a client, without a build.json, or with one it cannot read", () => {
    const dir = mkdtempSync(join(tmpdir(), "ownbase-web-build-"));
    try {
      expect(servedWebBuild(undefined)).toBeNull();
      expect(servedWebBuild(dir)).toBeNull();
      writeFileSync(join(dir, "build.json"), "{ not json");
      expect(servedWebBuild(dir)).toBeNull();
      writeFileSync(join(dir, "build.json"), JSON.stringify({ inputs: 42 }));
      expect(servedWebBuild(dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the browser client served by the workspace server", () => {
  let server: WorkspaceServer;
  let dataDir: string;
  let webDir: string;
  let base: string;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-web-data-"));
    webDir = mkdtempSync(join(tmpdir(), "ownbase-web-dist-"));
    mkdirSync(join(webDir, "assets"));
    writeFileSync(join(webDir, "index.html"), page);
    writeFileSync(join(webDir, ENTRY), entry);
    writeFileSync(join(webDir, `${ENTRY}.br`), brotliCompressSync(entry));
    writeFileSync(join(webDir, `${ENTRY}.gz`), gzipSync(entry));
    // A file the build left uncompressed is still sent, as it is.
    writeFileSync(join(webDir, STYLE), style);
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
      webDistPath: webDir,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(webDir, { recursive: true, force: true });
  });

  it("sends Brotli, gzip or the file itself, decoding to the same script", async () => {
    const br = await get(`${base}/${ENTRY}`, { "accept-encoding": "gzip, deflate, br" });
    const gz = await get(`${base}/${ENTRY}`, { "accept-encoding": "gzip" });
    const plain = await get(`${base}/${ENTRY}`, { "accept-encoding": "identity" });
    const none = await get(`${base}/${ENTRY}`);
    expect(br.headers["content-encoding"]).toBe("br");
    expect(gz.headers["content-encoding"]).toBe("gzip");
    for (const res of [br, gz, plain, none]) {
      expect(res.status).toBe(200);
      expect(decoded(res)).toBe(entry);
      expect(res.headers["content-type"]).toMatch(/^text\/javascript|^application\/javascript/);
      expect(String(res.headers.vary).toLowerCase()).toContain("accept-encoding");
      expect(res.headers["cache-control"]).toBe(HASHED_ASSET_CACHE);
      expect(res.headers["content-security-policy"]).toBe(CONTENT_SECURITY_POLICY);
      expect(res.headers.etag).toBeTruthy();
    }
    expect(br.body.length).toBeLessThan(gz.body.length);
    expect(gz.body.length).toBeLessThan(plain.body.length);
  });

  it("has the page asked about every time, and answers 304 while it is unchanged", async () => {
    const first = await get(`${base}/`, { "accept-encoding": "br" });
    expect(first.status).toBe(200);
    expect(first.body.toString("utf8")).toBe(page);
    expect(first.headers["cache-control"]).toBe(REVALIDATED_CACHE);
    const etag = String(first.headers.etag);
    const again = await get(`${base}/`, { "accept-encoding": "br", "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
  });

  it("serves the page, uncached, for a link into the app", async () => {
    const res = await get(`${base}/join?code=abc`);
    expect(res.status).toBe(200);
    expect(res.body.toString("utf8")).toBe(page);
    expect(res.headers["cache-control"]).toBe(REVALIDATED_CACHE);
  });
});
