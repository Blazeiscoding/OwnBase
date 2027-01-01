import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient, type WorkspaceState } from "../src/index.js";

/**
 * Which browser client the server hands out, as the socket's snapshot says,
 * so a tab opened before an update can tell it is out of date.
 */
const servers: WorkspaceServer[] = [];
const dirs: string[] = [];

function until(client: WorkspaceClient, predicate: (s: WorkspaceState) => boolean) {
  return new Promise<WorkspaceState>((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("timed out waiting for the connection"));
    }, 5000);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

async function connected(webDistPath?: string): Promise<WorkspaceState> {
  const server = await createWorkspaceServer({
    dataDir: ":memory:",
    port: 0,
    host: "127.0.0.1",
    mdns: false,
    rateLimits: false,
    ...(webDistPath ? { webDistPath } : {}),
  });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const { token } = await new Api(base).call(endpoints.register, {
    body: { handle: "owner", displayName: "owner", password: "password123" },
  });
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  return until(client, (s) => s.status === "online");
}

let webDir: string;
beforeAll(() => {
  webDir = mkdtempSync(join(tmpdir(), "ownbase-web-build-"));
  dirs.push(webDir);
  writeFileSync(join(webDir, "index.html"), "<!doctype html><title>OwnBase</title>");
  writeFileSync(join(webDir, "build.json"), JSON.stringify({ inputs: "served-inputs" }));
});

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("the browser client the server hands out", () => {
  it("is kept from the snapshot", async () => {
    expect((await connected(webDir)).servedWebBuild).toBe("served-inputs");
  });

  it("is null when the server serves no client", async () => {
    expect((await connected()).servedWebBuild).toBeNull();
  });
});
