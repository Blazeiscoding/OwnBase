import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError, WorkspaceClient } from "../src/index.js";
import type { WorkspaceState } from "../src/index.js";

/**
 * The account's default for what notifies (v53): changed from one device,
 * known on the others, followed by every conversation not given a level of
 * its own.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let token: string;
let general: string;

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
  timeoutMs = 5000,
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
    }, timeoutMs);
    const unsubscribe = client.store.subscribe((s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(s);
      }
    });
  });
}

async function online() {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  return client;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-notify-default-"));
  server = await createWorkspaceServer({
    dataDir,
    port: 0,
    mdns: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  token = (
    await new Api(base).call(endpoints.register, {
      body: { handle: "sam", displayName: "Sam", password: "password123" },
    })
  ).token;
  general = server.store.channels.byName("general")!.id;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("keywords (K11)", () => {
  it("arrive with the snapshot, are kept as the server tidied them, and reach other devices", async () => {
    const laptop = await online();
    const phone = await online();
    expect(laptop.state.keywords).toEqual([]);
    expect(await laptop.setKeywords([" release ", "Release", "launch day"])).toBeNull();
    expect(laptop.state.keywords).toEqual(["release", "launch day"]);
    await until(phone, (s) => s.keywords.length === 2, "the phone hearing of them");
    const refused = await laptop.setKeywords(["?!"]);
    expect(refused).toBeInstanceOf(ApiError);
    expect(laptop.state.keywords).toEqual(["release", "launch day"]);
    expect(await laptop.setKeywords([])).toBeNull();
  });
});

describe("the default for what notifies", () => {
  it("arrives with the snapshot, and a change reaches the account's other devices", async () => {
    const laptop = await online();
    const phone = await online();
    expect(laptop.state.notifyDefault).toBe("mentions");
    expect(laptop.state.prefs[general]).toMatchObject({ notifyChosen: false });

    expect(await laptop.preferences.setNotifyDefault("all")).toBeNull();
    expect(laptop.state.notifyDefault).toBe("all");
    await until(phone, (s) => s.notifyDefault === "all", "the phone hearing of it");
    await laptop.preferences.setNotifyDefault("mentions");
    await until(phone, (s) => s.notifyDefault === "mentions", "the change back");
  });
});
