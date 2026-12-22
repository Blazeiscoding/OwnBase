import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, ApiError, WorkspaceClient } from "../src/index.js";
import { endpoints, DEFAULT_MESSAGE_RULES } from "@ownbase/protocol";

let server: WorkspaceServer;
let owner: WorkspaceClient;
let member: WorkspaceClient;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const a = await api.call(endpoints.register, {
    body: { handle: "maya", displayName: "Maya", password: "password123" },
  });
  const b = await api.call(endpoints.register, {
    body: { handle: "sam", displayName: "Sam", password: "password123" },
  });
  owner = new WorkspaceClient(base, a.token);
  member = new WorkspaceClient(base, b.token);
  owner.connect();
  member.connect();
  await expect.poll(() => member.state.status).toBe("online");
  await expect.poll(() => owner.state.status).toBe("online");
});

afterEach(async () => {
  owner?.destroy();
  member?.destroy();
  await server?.stop();
});

/** Message rules (K25): kept by admins, and a refused send keeps its words and says why. */
describe("message rules", () => {
  it("are read and kept by an admin, not a member", async () => {
    expect(await owner.admin.messageRules()).toEqual(DEFAULT_MESSAGE_RULES);
    const kept = await owner.admin.setMessageRules({
      ...DEFAULT_MESSAGE_RULES,
      words: [" darn "],
    });
    expect(kept).toEqual({ ...DEFAULT_MESSAGE_RULES, words: ["darn"] });
    expect(await member.admin.messageRules()).toBeInstanceOf(ApiError);
  });

  it("refuse a send with a listed word, and keep its words to edit and retry", async () => {
    await owner.admin.setMessageRules({ ...DEFAULT_MESSAGE_RULES, words: ["darn"] });
    const general = Object.values(member.state.channels).find((c) => c.name === "general")!;
    member.send(general.id, "Well, darn.");
    await expect
      .poll(() => member.state.pending.find((p) => p.text === "Well, darn."))
      .toMatchObject({
        failed: true,
        refused: true,
        failureReason: "Your message has a word this workspace does not allow.",
      });
  });
});
