import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError, WorkspaceClient } from "../src/index.js";
import type { WorkspaceState } from "../src/index.js";

/**
 * Onboarding for new members (K26): Getting started kept for the account, so
 * putting it away on one device puts it away on the others, and the welcome
 * message an admin reads and keeps.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let owner: string;
let member: string;

function until(client: WorkspaceClient, predicate: (s: WorkspaceState) => boolean) {
  return new Promise<WorkspaceState>((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("timed out"));
    }, 5000);
    const unsubscribe = client.store.subscribe((s) => {
      if (!predicate(s)) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(s);
    });
  });
}

async function online(token: string) {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online");
  return client;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-getting-started-"));
  server = await createWorkspaceServer({ dataDir, port: 0, mdns: false, rateLimits: false });
  base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  owner = (await api.register({ handle: "maya", displayName: "Maya", password: "password123" }))
    .token;
  member = (
    await api.register({ handle: "jordan", displayName: "Jordan", password: "password123" })
  ).token;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("Getting started for a new member", () => {
  it("is unfinished from the snapshot, and put away on one device, goes from the others", async () => {
    const laptop = await online(member);
    const phone = await online(member);
    expect(laptop.state.gettingStartedDone).toBe(false);

    const saving = laptop.setGettingStartedDone(true);
    // Shown at once, before the server answers.
    expect(laptop.state.gettingStartedDone).toBe(true);
    expect(await saving).toBeNull();
    await until(phone, (s) => s.gettingStartedDone);

    expect(await phone.setGettingStartedDone(false)).toBeNull();
    await until(laptop, (s) => !s.gettingStartedDone);
  });

  it("puts it back when the server refuses", async () => {
    // A token that is no session: the server refuses the change.
    const stranger = new WorkspaceClient(base, "not-a-session-token");
    onTestFinished(() => stranger.destroy());
    stranger.store.setState({ gettingStartedDone: false });
    expect(await stranger.setGettingStartedDone(true)).toBeInstanceOf(ApiError);
    expect(stranger.state.gettingStartedDone).toBe(false);
  });
});

describe("the welcome message", () => {
  it("is read and kept by an admin, as the server kept it", async () => {
    const client = await online(owner);
    expect(await client.admin.welcomeMessage()).toEqual({ enabled: false, text: "" });
    expect(await client.admin.setWelcomeMessage({ enabled: true, text: " Hi #general " })).toEqual({
      enabled: true,
      text: "Hi #general",
    });
    const refused = await (await online(member)).admin.welcomeMessage();
    expect(refused).toBeInstanceOf(ApiError);
  });
});
