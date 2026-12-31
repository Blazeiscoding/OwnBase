import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { totalmem } from "node:os";
import { Writable } from "node:stream";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "@ownbase/protocol";
import type { WorkspaceServer } from "../src/server.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * GET /metrics for whoever keeps the server running (G15): there only when
 * the host gives a token, answered only to that token, and only counts.
 */
const TOKEN = "metrics-token-for-the-tests";
let server: WorkspaceServer | undefined;
let directory: string | undefined;
let base: string;
const sockets: WebSocket[] = [];

async function start(metricsToken?: string, logger: false | { stream: Writable } = false) {
  directory = tempDir("metrics");
  ({ server, base } = await startServer({
    dataDir: directory,
    logger,
    ...(metricsToken === undefined ? {} : { metricsToken }),
  }));
}

afterEach(async () => {
  for (const ws of sockets.splice(0)) ws.close();
  await server?.stop();
  server = undefined;
  if (directory) removeDir(directory);
  directory = undefined;
});

const scrape = (token: string | null = TOKEN) =>
  fetch(`${base}/metrics`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

/** The samples of a scrape, by name and labels as written, such as `a{b="c"}`. */
async function samples() {
  const response = await scrape();
  expect(response.status).toBe(200);
  const text = await response.text();
  const values = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const at = line.lastIndexOf(" ");
    values.set(line.slice(0, at), Number(line.slice(at + 1)));
  }
  return { text, values };
}

async function json<T>(path: string, token: string | null, body?: unknown, method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${path} answered ${response.status}`).toBe(true);
  return (await response.json()) as T;
}

/** Opens a signed-in socket and resolves once it is caught up. */
function connect(token: string) {
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
    sockets.push(ws);
    ws.on("open", () =>
      ws.send(
        JSON.stringify({ type: "hello", token, lastSeq: null, protocolVersion: PROTOCOL_VERSION }),
      ),
    );
    ws.on("message", (data) => {
      if ((JSON.parse(String(data)) as { type: string }).type === "synced") resolve(ws);
    });
    ws.on("error", reject);
  });
}

describe("the metrics address", () => {
  it("does not exist unless the host gives a token", async () => {
    await start();
    expect((await scrape()).status).toBe(404);
  });

  it("answers only the host's token", async () => {
    await start(TOKEN);
    const without = await scrape(null);
    expect(without.status).toBe(401);
    expect(without.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect((await scrape("metrics-token-for-the-test")).status).toBe(401);
    expect((await scrape(`${TOKEN}x`)).status).toBe(401);

    const right = await scrape();
    expect(right.status).toBe(200);
    expect(right.headers.get("content-type")).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(right.headers.get("cache-control")).toBe("no-store");
  });
});

describe("the log of what is asked every few seconds", () => {
  it("leaves out health checks and scrapes that work, and has those that fail", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, done) {
        lines.push(String(chunk));
        done();
      },
    });
    await start(TOKEN, { stream });
    const health = () => fetch(`${base}/api/health`).then((response) => response.status);
    expect(await health()).toBe(200);
    expect((await scrape()).status).toBe(200);
    expect((await scrape("another-token-altogether")).status).toBe(401);
    vi.spyOn(server!.store.db, "prepare").mockImplementationOnce(() => {
      throw new Error("the disk read failed");
    });
    expect(await health()).toBe(500);
    // Any other request is logged as before.
    expect((await fetch(`${base}/api/server-info`)).status).toBe(200);

    const logged = () =>
      lines
        .map(
          (line) =>
            JSON.parse(line) as {
              msg: string;
              req?: { url: string };
              res?: { statusCode: number };
              err?: { message: string };
            },
        )
        .filter((line) => line.req || line.res || line.err)
        .map((line) => [line.msg, line.req?.url ?? line.err?.message ?? line.res?.statusCode]);
    await expect.poll(logged).toEqual([
      ["request completed", "/metrics"],
      ["request failed", "the disk read failed"],
      ["request completed", "/api/health"],
      ["incoming request", "/api/server-info"],
      ["request completed", 200],
    ]);
  });
});

describe("what it counts", () => {
  it("has the process's memory, CPU, start time and open files, as Prometheus's clients name them", async () => {
    await start(TOKEN);
    const { text, values } = await samples();
    expect(text).toContain("# TYPE process_resident_memory_bytes gauge");
    expect(text).toContain("# TYPE process_cpu_seconds_total counter");
    expect(values.get("process_resident_memory_bytes")).toBeGreaterThan(10 * 1024 * 1024);
    expect(values.get("process_cpu_seconds_total")).toBeGreaterThan(0);
    expect(values.get("nodejs_heap_size_used_bytes")).toBeGreaterThan(0);
    expect(values.get("nodejs_heap_size_used_bytes")).toBeLessThan(
      values.get("process_resident_memory_bytes")!,
    );
    const started = values.get("process_start_time_seconds")!;
    expect(Math.abs(started - (Date.now() / 1000 - process.uptime()))).toBeLessThanOrEqual(1);
    if (existsSync("/proc/self/fd")) expect(values.get("process_open_fds")).toBeGreaterThan(2);
    else expect(values.has("process_open_fds")).toBe(false);
    // Only where something holds the process below the machine's memory.
    const limit = process.constrainedMemory();
    if (limit > 0 && limit < totalmem())
      expect(values.get("ownbase_memory_limit_bytes")).toBe(limit);
    else expect(values.has("ownbase_memory_limit_bytes")).toBe(false);

    const cpu = values.get("process_cpu_seconds_total")!;
    for (let spin = Date.now(); Date.now() - spin < 50;);
    expect((await samples()).values.get("process_cpu_seconds_total")).toBeGreaterThan(cpu);
  });

  it("has each metric, moving when the thing it counts happens", async () => {
    await start(TOKEN);
    const before = (await samples()).values;
    expect(before.get("ownbase_signed_in_sessions")).toBe(0);
    expect(before.get("ownbase_open_sockets")).toBe(0);
    expect(before.get("ownbase_app_sockets")).toBe(0);
    expect(before.get("ownbase_huddles")).toBe(0);
    expect(before.get("ownbase_files_stored")).toBe(0);
    expect(before.get("ownbase_database_bytes")).toBeGreaterThan(0);
    expect(before.get("ownbase_backups_enabled")).toBe(0);
    expect(before.get('ownbase_app_deliveries{state="waiting"}')).toBe(0);
    expect(before.get('ownbase_scheduled_messages{state="queued"}')).toBe(0);

    const { token } = await json<{ token: string }>("/api/auth/register", null, {
      handle: "alice",
      displayName: "Alice Example",
      password: "password123",
    });
    const { channels } = await json<{ channels: { id: string; name: string }[] }>(
      "/api/channels",
      token,
      undefined,
      "GET",
    );
    const general = channels.find((c) => c.name === "general")!.id;
    await json(`/api/channels/${general}/messages`, token, { text: "a secret plan" });

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(2048)]), "notes.bin");
    const upload = await fetch(`${base}/api/channels/${general}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    });
    expect(upload.ok).toBe(true);

    const ws = await connect(token);
    const joined = new Promise<void>((resolve) =>
      ws.on("message", (data) => {
        const frame = JSON.parse(String(data)) as { type: string; event?: { type: string } };
        if (frame.type === "ephemeral" && frame.event?.type === "huddle.join.result") resolve();
      }),
    );
    ws.send(JSON.stringify({ type: "huddle.join", channelId: general, requestId: "r1" }));
    await joined;

    const { text, values: after } = await samples();
    expect(after.get("ownbase_signed_in_sessions")).toBe(1);
    expect(after.get("ownbase_open_sockets")).toBe(1);
    expect(after.get("ownbase_connected_people")).toBe(1);
    expect(after.get("ownbase_huddles")).toBe(1);
    expect(after.get("ownbase_huddle_people")).toBe(1);
    expect(after.get("ownbase_files_stored")).toBe(1);
    expect(after.get("ownbase_files_stored_bytes")).toBe(2048);
    expect(after.get("ownbase_events_written_total")).toBeGreaterThan(
      before.get("ownbase_events_written_total")!,
    );

    // Requests by the route's pattern, never the address asked for.
    expect(
      after.get(
        'ownbase_http_requests_total{method="POST",route="/api/channels/:id/messages",code="201"}',
      ),
    ).toBe(1);
    expect(
      after.get(
        'ownbase_http_request_duration_seconds_count{method="POST",route="/api/channels/:id/messages"}',
      ),
    ).toBe(1);
    expect(
      after.get(
        'ownbase_http_request_duration_seconds_bucket{method="POST",route="/api/channels/:id/messages",le="+Inf"}',
      ),
    ).toBe(1);
    expect(after.get('ownbase_http_requests_total{method="GET",route="/metrics",code="200"}')).toBe(
      1,
    );

    // Counts only: nobody's name, handle, id or words.
    for (const secret of ["alice", "Alice Example", "a secret plan", "notes.bin", general, token])
      expect(text).not.toContain(secret);

    ws.close();
  });
});
