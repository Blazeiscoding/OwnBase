import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";
import type { User } from "@ownbase/protocol";
import { ApiError, WorkspaceClient } from "../src/index.js";
import { network } from "./network.js";

const net = network({ offline: true });

/**
 * What the UI asks of the client: news it listens for, and changes whose
 * answer the store keeps, so no screen has to write the store itself (U6).
 */
const user = (id: string, extra: Partial<User> = {}) =>
  ({ id, handle: id.toLowerCase(), displayName: id, role: "member", ...extra }) as User;

function signedIn() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const sam = user("U_SAM", { role: "owner" });
  const kai = user("U_KAI");
  client.store.setState({ self: sam, users: { [sam.id]: sam, [kai.id]: kai } });
  return { client, sam, kai };
}

afterEach(() => vi.restoreAllMocks());

describe("listening to a client", () => {
  const connected: WorkspaceClient[] = [];
  afterEach(() => {
    for (const client of connected.splice(0)) client.destroy();
  });
  /** A client whose server is the test. */
  function listening() {
    const { client } = signedIn();
    client.connect();
    connected.push(client);
    return { client };
  }
  let seq = 0;
  /** The server says a message was deleted. */
  const emit = (_client: WorkspaceClient, messageId: string) =>
    net.deliver({
      type: "event",
      envelope: {
        seq: ++seq,
        event: { type: "message.deleted", channelId: "C1", messageId, threadRootId: null },
      },
    });

  it("tells every listener, and stops telling only the one that left", () => {
    const { client } = listening();
    const heard: string[] = [];
    const stopFirst = client.on("messageDeleted", (id) => heard.push(`first ${id}`));
    client.on("messageDeleted", (id) => heard.push(`second ${id}`));
    emit(client, "M1");
    stopFirst();
    emit(client, "M2");
    expect(heard).toEqual(["first M1", "second M1", "second M2"]);
  });

  it("keeps telling the others, and applies the event, when one listener throws", () => {
    const { client } = listening();
    const failed = vi.spyOn(console, "error").mockImplementation(() => {});
    const heard: string[] = [];
    client.on("messageDeleted", () => {
      throw new TypeError("Illegal constructor");
    });
    client.on("messageDeleted", (id) => heard.push(id));
    emit(client, "M1");
    expect(heard).toEqual(["M1"]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(client.state.lastSeq).toBe(seq);
    expect(client.state.changedContent.C1).toBe(seq);
  });
});

describe("changes whose answer the client keeps", () => {
  it("shows a friendship as the server answered it", async () => {
    const { client } = signedIn();
    vi.spyOn(client.api, "updateFriend").mockResolvedValue({
      friends: [{ userId: "U_KAI", status: "outgoing" }],
    } as never);
    expect(await client.setFriendship("U_KAI", "request")).toBeNull();
    expect(client.state.friends).toEqual([{ userId: "U_KAI", status: "outgoing" }]);
  });

  it("says why a friendship did not change, and leaves the list as it was", async () => {
    const { client } = signedIn();
    vi.spyOn(client.api, "updateFriend").mockRejectedValue(new ApiError(400, "invalid_friend"));
    expect(await client.setFriendship("U_KAI", "request")).toMatchObject({
      code: "invalid_friend",
    });
    expect(client.state.friends).toEqual([]);
  });
});

describe("account and admin changes that are refused", () => {
  it("answers with the server's refusal rather than throwing it", async () => {
    const { client } = signedIn();
    spyOnEndpoint(client.api, endpoints.changePassword).mockRejectedValue(
      new ApiError(403, "invalid_credentials"),
    );
    expect(await client.account.changePassword("old", "new-password")).toMatchObject({
      status: 403,
      code: "invalid_credentials",
    });
  });

  it("answers an unreachable workspace as a network error", async () => {
    const { client } = signedIn();
    vi.spyOn(client.api, "call").mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await client.admin.reports()).toMatchObject({ code: "network_error" });
  });

  it("refuses a sign-in link that leaves the workspace's server", async () => {
    const { client } = signedIn();
    vi.spyOn(client.api, "connectSignIn").mockResolvedValue({
      url: "https://elsewhere.example/steal",
    } as never);
    const method = { id: "oidc", name: "Okta", connect: "/api/ee/sso/connect" } as never;
    expect(await client.account.linkSignInUrl(method)).toMatchObject({
      code: "invalid_response",
    });
  });

  it("gives a settings button's download as an address on the workspace's server (P12)", async () => {
    const { client } = signedIn();
    const run = vi.spyOn(client.api, "runSettingsAction").mockResolvedValue({
      download: "/api/compliance/export?download=one-time-ticket",
    });
    expect(await client.admin.runSettingsAction("/api/compliance/export")).toEqual({
      download: `${client.api.baseUrl}/api/compliance/export?download=one-time-ticket`,
    });
    run.mockResolvedValue({ download: "https://elsewhere.example/steal" });
    expect(await client.admin.runSettingsAction("/api/compliance/export")).toMatchObject({
      code: "invalid_response",
    });
  });
});

describe("app changes", () => {
  it("answers with the server's refusal, or a network error, rather than throwing", async () => {
    const { client } = signedIn();
    spyOnEndpoint(client.api, endpoints.createCommand).mockRejectedValue(
      new ApiError(409, "command_taken", "/deploy is already in use"),
    );
    expect(
      await client.apps.createCommand("A_DEPLOY", { command: "deploy", url: "https://x.test" }),
    ).toMatchObject({ status: 409, code: "command_taken", message: "/deploy is already in use" });
    spyOnEndpoint(client.api, endpoints.deleteApp).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    expect(await client.apps.remove("A_DEPLOY")).toMatchObject({ code: "network_error" });
  });
});

describe("the largest file a workspace takes", () => {
  it("is asked once, and asked again after the server could not say", async () => {
    const { client } = signedIn();
    const usage = spyOnEndpoint(client.api, endpoints.myStorageUsage)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue({ maxFileBytes: 1_000 } as never);
    expect(await client.maxFileBytes()).toBeNull();
    expect(await client.maxFileBytes()).toBe(1_000);
    expect(await client.maxFileBytes()).toBe(1_000);
    expect(usage).toHaveBeenCalledTimes(2);
  });
});

describe("signing out", () => {
  it("is on purpose once asked for, and not after it failed", async () => {
    const { client } = signedIn();
    spyOnEndpoint(client.api, endpoints.logout).mockRejectedValueOnce(
      new TypeError("Failed to fetch"),
    );
    expect(await client.signOut()).toMatchObject({ code: "network_error" });
    expect(client.signedOutOnPurpose).toBe(false);
    spyOnEndpoint(client.api, endpoints.logout).mockResolvedValue({ ok: true });
    expect(await client.signOut()).toBeNull();
    expect(client.signedOutOnPurpose).toBe(true);
  });
});
