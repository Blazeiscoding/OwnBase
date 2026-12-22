import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError, WorkspaceClient, type WorkspaceState } from "../src/index.js";

/**
 * Sidebar sections on the client (E8): the list comes with the snapshot and
 * keeps up with the account's other devices; a new order shows at once and
 * one refused shows what the server last said; deleting one lets its
 * conversations go.
 */
let server: WorkspaceServer;
let base: string;
let dataDir: string;
let token: string;

function until(
  client: WorkspaceClient,
  predicate: (s: WorkspaceState) => boolean,
  label = "condition",
): Promise<WorkspaceState> {
  return new Promise((resolve, reject) => {
    if (predicate(client.state)) return resolve(client.state);
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`timed out waiting for ${label}`));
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

async function online() {
  const client = new WorkspaceClient(base, token);
  onTestFinished(() => client.destroy());
  client.connect();
  await until(client, (s) => s.status === "online", "connection");
  return client;
}
const names = (s: WorkspaceState) => (s.sidebarSections ?? []).map((section) => section.name);
async function made<T>(answer: Promise<T | ApiError>): Promise<T> {
  const value = await answer;
  if (value instanceof ApiError) throw value;
  return value;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-client-sections-"));
  server = await createWorkspaceServer({ dataDir, port: 0, mdns: false, rateLimits: false });
  base = `http://127.0.0.1:${server.port}`;
  token = (
    await new Api(base).call(endpoints.register, {
      body: { handle: "alice", displayName: "Alice", password: "password123" },
    })
  ).token;
});

afterAll(async () => {
  await server.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("sidebar sections on the client", () => {
  it("come with the snapshot and keep up with the account's other devices", async () => {
    const laptop = await online();
    const phone = await online();
    expect(laptop.state.sidebarSections).toEqual([]);

    const work = await made(laptop.preferences.createSidebarSection("  Work "));
    expect(work).toEqual({ id: expect.any(String), name: "Work" });
    expect(names(laptop.state)).toEqual(["Work"]);
    await until(phone, (s) => names(s).join() === "Work", "the phone to hear it");
    // A device signing in now has it from the start.
    expect(names((await online()).state)).toEqual(["Work"]);

    expect(await laptop.preferences.renameSidebarSection(work.id, "Projects")).toBeNull();
    expect(names(laptop.state)).toEqual(["Projects"]);
    await until(phone, (s) => names(s).join() === "Projects", "the rename");

    // A conversation moved in shows there at once, and on the other device.
    const general = Object.values(laptop.state.channels).find((c) => c.name === "general")!;
    // Resolves with a refusal rather than rejecting; what shows meanwhile is checked.
    void laptop.preferences.setChannelPrefs(general.id, { sectionId: work.id, starred: false });
    expect(laptop.state.prefs[general.id]?.sectionId).toBe(work.id);
    await until(phone, (s) => s.prefs[general.id]?.sectionId === work.id, "the move");

    // Deleting the section lets it go, here and there.
    expect(await laptop.preferences.deleteSidebarSection(work.id)).toBeNull();
    expect(laptop.state.sidebarSections).toEqual([]);
    await until(
      phone,
      (s) => s.sidebarSections?.length === 0 && s.prefs[general.id]?.sectionId === null,
      "the phone to let it go",
    );
  });
});
