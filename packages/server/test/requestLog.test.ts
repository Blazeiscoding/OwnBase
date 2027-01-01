import { afterEach, describe, expect, it, vi } from "vitest";
import { Writable } from "node:stream";
import type { LogLevel } from "../src/config.js";
import type { WorkspaceServer } from "../src/server.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * The request log: one line for each request, with what was asked, how it
 * ended, how long it took and how big the answer was, at a level the host
 * chooses (--log-level).
 */
const TOKEN = "metrics-token-for-the-tests";
let server: WorkspaceServer | undefined;
let directory: string | undefined;
let base: string;

interface Line {
  level: number;
  msg: string;
  reqId?: string;
  req?: { method: string; url: string; remoteAddress?: string; remotePort?: number };
  res?: { statusCode: number };
  responseTime?: number;
  bytes?: number;
}

async function start(logLevel?: LogLevel) {
  const written: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      written.push(String(chunk));
      done();
    },
  });
  directory = tempDir("request-log");
  ({ server, base } = await startServer({
    dataDir: directory,
    logger: { stream },
    metricsToken: TOKEN,
    ...(logLevel ? { logLevel } : {}),
  }));
  const lines = () => written.map((line) => JSON.parse(line) as Line);
  return { lines, requestLines: () => lines().filter((line) => line.req || line.res) };
}

async function get(path: string, headers: Record<string, string> = {}): Promise<number> {
  const response = await fetch(base + path, { headers });
  await response.arrayBuffer();
  return response.status;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.stop();
  server = undefined;
  if (directory) removeDir(directory);
  directory = undefined;
});

describe("a request's line in the log", () => {
  it("is one line, with the method, the redacted address, the status, the time and the size", async () => {
    const { requestLines } = await start();
    expect(await get("/api/server-info")).toBe(200);
    expect(await get("/api/gifs?q=private-words&limit=5")).toBe(401);

    await expect.poll(() => requestLines().length).toBe(2);
    const [info, gifs] = requestLines();
    expect(info).toMatchObject({
      level: 30,
      msg: "request completed",
      req: { method: "GET", url: "/api/server-info", remoteAddress: "127.0.0.1" },
      res: { statusCode: 200 },
    });
    expect(info!.responseTime).toBeGreaterThanOrEqual(0);
    expect(info!.bytes).toBeGreaterThan(0);
    expect(info!.req).not.toHaveProperty("remotePort");
    expect(gifs).toMatchObject({
      req: { url: "/api/gifs?q=REDACTED&limit=5" },
      res: { statusCode: 401 },
    });
    expect(JSON.stringify(requestLines())).not.toContain("private-words");
    expect(requestLines().map((line) => line.msg)).not.toContain("incoming request");
  });
});

describe("the log level", () => {
  it("leaves health checks and scrapes that work out at info, and writes them at debug", async () => {
    const { requestLines } = await start("debug");
    expect(await get("/api/health")).toBe(200);
    expect(await get("/metrics", { authorization: `Bearer ${TOKEN}` })).toBe(200);
    await expect
      .poll(() => requestLines().map((line) => [line.level, line.req?.url]))
      .toEqual([
        [20, "/api/health"],
        [20, "/metrics"],
      ]);
  });

  it("writes no request at warn, but still a scrape that failed", async () => {
    const { lines } = await start("warn");
    expect(await get("/api/server-info")).toBe(200);
    expect(await get("/metrics", { authorization: "Bearer another-token-altogether" })).toBe(401);
    await expect
      .poll(() => lines().map((line) => [line.level, line.req?.url, line.res?.statusCode]))
      .toEqual([[40, "/metrics", 401]]);
  });

  it("writes only failures at error, and no line for the requests around them", async () => {
    const { lines } = await start("error");
    expect(await get("/api/server-info")).toBe(200);
    expect(await get("/metrics", { authorization: "Bearer another-token-altogether" })).toBe(401);
    vi.spyOn(server!.store.db, "prepare").mockImplementationOnce(() => {
      throw new Error("the disk read failed");
    });
    expect(await get("/api/health")).toBe(500);
    // Lines are written in order, so once the failure is there the requests
    // before it would be too.
    await expect
      .poll(() => lines().map((line) => [line.level, line.msg]))
      .toEqual([[50, "request failed"]]);
  });
});
