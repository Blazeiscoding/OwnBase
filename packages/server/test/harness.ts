import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import WebSocket from "ws";
import { PROTOCOL_VERSION, type ServerToClient } from "@ownbase/protocol";
import type { ServerOptions } from "../src/options.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";

/**
 * What the server's tests share: a workspace server on a free port in a
 * folder of its own, requests to it, accounts made in it and sockets to it.
 * A test file keeps its own short helpers on top, named as its tests read.
 */

/** An account a test made: its session's token and its id. */
export interface Account {
  token: string;
  id: string;
}

/** A request's answer: its status, the body read as JSON when it is JSON, and its bytes. */
export interface Answer {
  status: number;
  /** Whatever the route answered, for the test to read. */
  body: any;
  bytes: Buffer;
  headers: Headers;
}

/** A new, empty folder for a workspace, removed by `removeDir`. */
export const tempDir = (name: string) => mkdtempSync(join(tmpdir(), `ownbase-${name}-`));

export const removeDir = (dir: string) => rmSync(dir, { recursive: true, force: true });

/**
 * A workspace server on 127.0.0.1 and a free port, with no rate limits, no
 * logging and no mDNS unless `options` says otherwise.
 */
export async function startServer(
  options: Partial<ServerOptions> & { dataDir: string },
): Promise<{ server: WorkspaceServer; base: string }> {
  const server = await createWorkspaceServer({
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
    logger: false,
    ...options,
  });
  return { server, base: `http://127.0.0.1:${server.port}` };
}

/**
 * Calls `path` on the server at `base`: JSON when `body` is anything but a
 * Buffer, signed in when `token` is given.
 */
export async function request(
  base: string,
  path: string,
  {
    body,
    method = "POST",
    token = null,
    type = "application/json",
  }: { body?: unknown; method?: string; token?: string | null; type?: string } = {},
): Promise<Answer> {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": type }),
    },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: Answer["body"] = {};
  try {
    json = bytes.length ? JSON.parse(bytes.toString("utf8")) : {};
  } catch {
    // Not JSON: a picture, a page or a file.
  }
  return { status: response.status, body: json, bytes, headers: response.headers };
}

/** Makes an account with the password "password123"; the first one made owns the workspace. */
export async function register(
  base: string,
  handle: string,
  extra: Record<string, unknown> = {},
): Promise<Account> {
  const made = await request(base, "/api/auth/register", {
    body: { handle, displayName: handle, password: "password123", ...extra },
  });
  if (made.status !== 201 && made.status !== 200)
    throw new Error(`register ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
  return { token: made.body.token as string, id: made.body.user.id as string };
}

/**
 * Opens a socket for `token`, says hello and waits for `ready`. Every frame
 * it is sent goes into the array returned, oldest first. The socket goes
 * into `sockets`, for the test to end with `closeSockets`.
 */
export async function connect(
  base: string,
  token: string,
  sockets: WebSocket[],
  lastSeq: number | null = null,
): Promise<ServerToClient[]> {
  const ws = new WebSocket(base.replace("http", "ws") + "/ws");
  sockets.push(ws);
  const frames: ServerToClient[] = [];
  ws.on("message", (data) => frames.push(JSON.parse(String(data)) as ServerToClient));
  ws.on("open", () =>
    ws.send(JSON.stringify({ type: "hello", token, lastSeq, protocolVersion: PROTOCOL_VERSION })),
  );
  await expect.poll(() => frames.some((f) => f.type === "ready")).toBe(true);
  return frames;
}

/** Ends every socket a test opened. */
export function closeSockets(sockets: WebSocket[]): void {
  for (const ws of sockets.splice(0)) ws.terminate();
}
