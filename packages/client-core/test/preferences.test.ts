import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { endpoints } from "@ownbase/protocol";
import type { ChannelPrefs } from "@ownbase/protocol";
import { Api, WorkspaceClient, ApiError } from "../src/index.js";
import { timelineMessages } from "../src/messageCache.js";
import { network } from "./network.js";
import { pastSpies, spyOnEndpoint } from "./endpointSpy.js";

const net = network();

// The client's optimistic writes show at once and resolve with the server's
// refusal rather than reject, so tests start them with `void` to look at what
// shows meanwhile.

let server: WorkspaceServer;
let client: WorkspaceClient;
/** The same account on another device. */
let elsewhere: Api;
let owner: Api;
let base: string;
let memberToken: string;
let channelId: string;

beforeEach(async () => {
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
  });
  base = `http://127.0.0.1:${server.port}`;
  const api = new Api(base);
  const a = await api.call(endpoints.register, {
    body: { handle: "owner", displayName: "Owner", password: "password123" },
  });
  const b = await api.call(endpoints.register, {
    body: {
      handle: "member",
      displayName: "Member",
      password: "password123",
    },
  });
  owner = new Api(base, a.token);
  elsewhere = new Api(base, b.token);
  memberToken = b.token;
  client = new WorkspaceClient(base, b.token);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
});

afterEach(async () => {
  client?.destroy();
  await server?.stop();
  vi.restoreAllMocks();
});

/** Holds the next preference request until the test says how it ends. */
function holdNextPrefsRequest() {
  let fail = () => {};
  let pass = () => {};
  const real = pastSpies(client.api, endpoints.setChannelPrefs);
  spyOnEndpoint(client.api, endpoints.setChannelPrefs).mockImplementationOnce(
    (input) =>
      new Promise((resolve, reject) => {
        fail = () => reject(new Error("offline"));
        pass = () => void real(input).then(resolve, reject);
      }),
  );
  return { fail: () => fail(), pass: () => pass() };
}

const shown = () => client.state.prefs[channelId];
const stored = (): ChannelPrefs | null => {
  const userId = client.state.self!.id;
  return server.store.channels.prefs(channelId, userId);
};

describe("a notification choice for a channel", () => {
  it("keeps a later choice when an earlier one fails", async () => {
    expect(shown()?.notifyLevel).toBe("mentions");
    const first = holdNextPrefsRequest();
    void client.preferences.setChannelPrefs(channelId, { notifyLevel: "all" });
    void client.preferences.setChannelPrefs(channelId, { notifyLevel: "nothing" });
    expect(shown()?.notifyLevel).toBe("nothing");

    // The first request fails after the second was chosen. It used to put
    // back what was there before the first: "mentions".
    first.fail();
    await expect.poll(() => stored()?.notifyLevel).toBe("nothing");
    await expect.poll(() => client.state.prefsWrites[channelId]).toBeUndefined();
    expect(shown()?.notifyLevel).toBe("nothing");
  });

  it("shows what the server has after a refusal, and keeps the choice to try again", async () => {
    const refused = holdNextPrefsRequest();
    void client.preferences.setChannelPrefs(channelId, { muted: true });
    expect(shown()?.muted).toBe(true);
    refused.fail();

    await expect
      .poll(() => client.state.prefsWrites[channelId])
      .toEqual({ saving: false, failed: { muted: true } });
    expect(shown()?.muted).toBe(false);

    client.preferences.retryChannelPrefs(channelId);
    expect(shown()?.muted).toBe(true);
    await expect.poll(() => stored()?.muted).toBe(true);
    await expect.poll(() => client.state.prefsWrites[channelId]).toBeUndefined();
    expect(shown()?.muted).toBe(true);
  });

  it("sends nothing more from a closed client, so its replacement's choice stands (REV-11)", async () => {
    const first = holdNextPrefsRequest();
    const sent = spyOnEndpoint(client.api, endpoints.setChannelPrefs);
    void client.preferences.setChannelPrefs(channelId, { notifyLevel: "all" });
    void client.preferences.setChannelPrefs(channelId, { muted: true });
    client.destroy();
    const replacement = new WorkspaceClient(base, memberToken);
    replacement.connect();
    try {
      await expect.poll(() => replacement.state.status).toBe("online");
      void replacement.preferences.setChannelPrefs(channelId, {
        muted: false,
        notifyLevel: "nothing",
      });
      await expect
        .poll(() => stored())
        .toEqual({
          notifyLevel: "nothing",
          notifyChosen: true,
          muted: false,
          starred: false,
          sectionId: null,
          hiddenSeq: null,
        });
      first.pass();
      await new Promise((resolve) => setTimeout(resolve, 100));
      // The held request went; the closed client's waiting "muted" did not.
      expect(sent).toHaveBeenCalledOnce();
      expect(stored()?.muted).toBe(false);
    } finally {
      replacement.destroy();
    }
  });

  it("does not bring back a channel this account has left while a choice was out", async () => {
    const { channel } = await owner.call(endpoints.createChannel, {
      body: { name: "side-project", type: "public" },
    });
    await elsewhere.call(endpoints.joinChannel, { params: { id: channel.id } });
    await expect.poll(() => client.state.memberships[channel.id]).toBeDefined();

    let fail = () => {};
    spyOnEndpoint(client.api, endpoints.setChannelPrefs).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    );
    void client.preferences.setChannelPrefs(channel.id, { muted: true });
    await elsewhere.call(endpoints.leaveChannel, { params: { id: channel.id } });
    await expect.poll(() => client.state.prefs[channel.id]).toBeUndefined();

    fail();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.state.prefs[channel.id]).toBeUndefined();
    expect(client.state.prefsWrites[channel.id]).toBeUndefined();
  });
});

/** A star on a conversation (UX-20) is one more of these choices, and travels the same way. */
describe("a star on a conversation", () => {
  it("shows at once and is saved", async () => {
    expect(shown()?.starred).toBe(false);
    const held = holdNextPrefsRequest();
    void client.preferences.setChannelPrefs(channelId, { starred: true });
    expect(shown()?.starred).toBe(true);
    held.pass();
    await expect.poll(() => stored()?.starred).toBe(true);
    await expect.poll(() => client.state.prefsWrites[channelId]).toBeUndefined();
    expect(shown()).toEqual({
      notifyLevel: "mentions",
      notifyChosen: false,
      muted: false,
      starred: true,
      sectionId: null,
      hiddenSeq: null,
    });
  });
});

describe("Do Not Disturb", () => {
  it("keeps a later snooze when an earlier one fails, and nothing else in the profile moves", async () => {
    let fail = () => {};
    spyOnEndpoint(client.api, endpoints.updateMe).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    );
    const soon = Date.now() + 60_000;
    const later = Date.now() + 3_600_000;
    void client.preferences.snoozeNotificationsUntil(soon);
    void client.preferences.snoozeNotificationsUntil(later);
    expect(client.state.self?.dndUntil).toBe(later);

    // The later one waits for the first, and goes once it has failed.
    fail();
    await expect.poll(async () => (await elsewhere.call(endpoints.me)).user.dndUntil).toBe(later);
    // It used to put the whole profile back as it was before the first.
    expect(client.state.self?.dndUntil).toBe(later);
  });
});

/**
 * Requests for one thing reaching the server out of order, or all failing
 * (RECHECK-05). The server ends with the latest choice, and so does the
 * screen; when every attempt fails, the screen goes back to what the server
 * has, not to the opposite of the last choice.
 */
describe("choices that reach the server out of order, or not at all", () => {
  type Held = "pinMessage" | "unpinMessage" | "saveMessage" | "unsaveMessage";
  /** Holds the next call to `endpoint` until the test forwards it to the server, or fails it. */
  function holdNext(endpoint: Held) {
    let forward = () => {};
    let fail = () => {};
    const real = pastSpies(client.api, endpoints[endpoint]);
    spyOnEndpoint(client.api, endpoints[endpoint]).mockImplementationOnce(
      (input) =>
        new Promise((resolve, reject) => {
          forward = () => void real(input).then(resolve, reject);
          fail = () => reject(new Error("offline"));
        }),
    );
    return { forward: () => forward(), fail: () => fail() };
  }

  async function postedMessage() {
    await client.history.loadTimeline(channelId);
    const { message } = await owner.call(endpoints.sendMessage, {
      params: { id: channelId },
      body: { text: "choose", nonce: "choose" },
    });
    await expect
      .poll(() => timelineMessages(client.state, channelId).some((m) => m.id === message.id))
      .toBe(true);
    return message;
  }
  const shownPinned = (id: string) =>
    timelineMessages(client.state, channelId).find((m) => m.id === id)!.pinned;
  const serverPinned = async (id: string) =>
    (
      await owner.call(endpoints.listPins, { params: { id: channelId }, query: { limit: 30 } })
    ).messages.some((m) => m.id === id);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  it("sends an unpin only once the pin before it is answered, and ends unpinned (GL-13)", async () => {
    const message = await postedMessage();
    const pin = holdNext("pinMessage");
    const unpin = spyOnEndpoint(client.api, endpoints.unpinMessage);
    void client.messages.togglePin(message);
    const unpinning = client.messages.togglePin({ ...message, pinned: true });
    await settle();
    // Nothing else goes out while the pin is unanswered.
    expect(unpin).not.toHaveBeenCalled();
    expect(shownPinned(message.id)).toBe(false);
    pin.forward();
    expect(await unpinning).toBeNull();
    expect(unpin).toHaveBeenCalledOnce();
    expect(await serverPinned(message.id)).toBe(false);
    expect(shownPinned(message.id)).toBe(false);
  });

  it("goes back to not pinned when both a pin and the unpin after it fail", async () => {
    const message = await postedMessage();
    spyOnEndpoint(client.api, endpoints.pinMessage).mockRejectedValueOnce(new Error("offline"));
    spyOnEndpoint(client.api, endpoints.unpinMessage).mockRejectedValueOnce(new Error("offline"));
    const pinning = client.messages.togglePin(message);
    const unpinning = client.messages.togglePin({ ...message, pinned: true });
    expect(await Promise.all([pinning, unpinning])).toEqual([
      expect.any(ApiError),
      expect.any(ApiError),
    ]);
    // It used to show pinned: the opposite of the unpin that failed.
    expect(shownPinned(message.id)).toBe(false);
    expect(await serverPinned(message.id)).toBe(false);
  });

  it("shows what the server kept when the pin lands and the unpin after it fails", async () => {
    const message = await postedMessage();
    spyOnEndpoint(client.api, endpoints.unpinMessage).mockRejectedValueOnce(new Error("offline"));
    expect(await client.messages.togglePin(message)).toBeNull();
    expect(await client.messages.togglePin({ ...message, pinned: true })).toBeInstanceOf(ApiError);
    expect(shownPinned(message.id)).toBe(true);
    expect(await serverPinned(message.id)).toBe(true);
  });

  it("does not let the echo of an earlier choice flip the screen while a later one is unanswered", async () => {
    const message = await postedMessage();
    const unpin = holdNext("unpinMessage");
    await client.messages.togglePin(message);
    const unpinning = client.messages.togglePin({ ...message, pinned: true });
    // The pin's own echo arrives now; the unpin is still unanswered.
    await settle();
    expect(shownPinned(message.id)).toBe(false);
    unpin.forward();
    expect(await unpinning).toBeNull();
    await settle();
    expect(shownPinned(message.id)).toBe(false);
    expect(await serverPinned(message.id)).toBe(false);
  });

  it("ends on the latest choice after reconnecting while it was unanswered", async () => {
    const message = await postedMessage();
    const pin = holdNext("pinMessage");
    const pinning = client.messages.togglePin(message);
    net.drop(memberToken);
    await expect.poll(() => client.state.status).toBe("reconnecting");
    net.networkBack();
    await expect.poll(() => client.state.status).toBe("online");
    pin.forward();
    expect(await pinning).toBeNull();
    await settle();
    expect(await serverPinned(message.id)).toBe(true);
    expect(shownPinned(message.id)).toBe(true);
  });
});
