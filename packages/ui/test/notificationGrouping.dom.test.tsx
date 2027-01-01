import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { Navigation } from "../src/lib/navigation.js";
import { conversationTag, startNotifications } from "../src/lib/notifications.js";
import { webPlatform, type NotificationAbout, type Platform } from "../src/platform.js";

/**
 * One notification per conversation (item 31): a newer message replaces the
 * last and counts what waits, a thread is a conversation of its own, and a
 * conversation's notifications close once it is read, here or on another
 * device, those the server pushed while the browser was closed included.
 */
const person = (id: string, displayName: string): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const sam = person("U_SAM", "Sam");
const maya = person("U_MAYA", "Maya");
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
};

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A workspace whose notifications go to `platform`, and messages that arrive in it. */
function workspace(platform: Platform, preview: "full" | "none" = "full") {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [maya.id]: maya },
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
  });
  const navigation = new Navigation(client, client.baseUrl, { channelId: null });
  onTestFinished(
    startNotifications({
      client,
      navigation,
      platform,
      preview: () => preview,
      account: () => "sam@test",
      hear: () => {},
    }),
  );
  let seq = 0;
  const arrive = (text: string, over: Partial<Message> = {}) => {
    seq++;
    const message = {
      id: `M${seq}`,
      channelId: general.id,
      userId: maya.id,
      text: `<@${sam.id}> ${text}`,
      seq,
      threadRootId: null,
      broadcast: false,
      createdAt: 0,
      editedAt: null,
      reactions: [],
      ...over,
    } as unknown as Message;
    (client as unknown as { events: { emit: (...args: unknown[]) => void } }).events.emit(
      "message",
      message,
      { live: true },
    );
    return message;
  };
  /** As the socket says when this account reads the channel on any device. */
  const readChannelTo = (upTo: number) =>
    client.store.setState((s) => ({ memberships: { ...s.memberships, [general.id]: upTo } }));
  return { client, arrive, readChannelTo };
}

function recordingPlatform() {
  const notify = vi.fn<Platform["notify"]>();
  const closes: ((about: NotificationAbout) => boolean)[] = [];
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify,
    closeNotifications: (isRead) => void closes.push(isRead),
  };
  return { platform, notify, closes };
}

describe("a conversation's notification", () => {
  it("is replaced by the next message there, which counts what waits", () => {
    const { platform, notify } = recordingPlatform();
    const { arrive } = workspace(platform);
    const first = arrive("lunch?");
    const second = arrive("at one");
    expect(notify).toHaveBeenCalledTimes(2);
    const [firstTitle, , , firstOptions] = notify.mock.calls[0]!;
    const [secondTitle, secondBody, , secondOptions] = notify.mock.calls[1]!;
    expect(firstTitle).toBe("Maya in #general");
    expect(firstOptions).toMatchObject({
      tag: "sam@test c:C_GENERAL",
      about: [first],
      replaces: "c:C_GENERAL",
    });
    expect(secondTitle).toBe("Maya in #general (2 new)");
    expect(secondBody).toBe("@Sam at one");
    // The same tag, so the browser or system shows one, the latest.
    expect(secondOptions).toMatchObject({ tag: "sam@test c:C_GENERAL", about: [second] });
  });

  it("counts in words of its own where the device shows nothing about messages", () => {
    const { platform, notify } = recordingPlatform();
    const { arrive } = workspace(platform, "none");
    arrive("lunch?");
    arrive("at one");
    expect(notify.mock.calls.map(([title, body]) => [title, body])).toEqual([
      ["New message", "Open OwnBase to read it."],
      ["2 new messages", "Open OwnBase to read it."],
    ]);
  });

  it("is a thread's own for a reply only in the thread", () => {
    expect(conversationTag({ channelId: "C1", threadRootId: null, broadcast: false })).toBe("c:C1");
    expect(conversationTag({ channelId: "C1", threadRootId: "M9", broadcast: false })).toBe("t:M9");
    // Also sent to the channel, it is read there.
    expect(conversationTag({ channelId: "C1", threadRootId: "M9", broadcast: true })).toBe("c:C1");
  });

  it("closes once read on any device, and counts again from there", () => {
    const { platform, notify, closes } = recordingPlatform();
    const { arrive, readChannelTo } = workspace(platform);
    const first = arrive("lunch?");
    const second = arrive("at one");
    readChannelTo(first.seq);
    let isRead = closes.at(-1)!;
    expect(isRead(first)).toBe(true);
    expect(isRead(second)).toBe(false);

    readChannelTo(second.seq);
    isRead = closes.at(-1)!;
    expect(isRead(second)).toBe(true);
    arrive("anyone?");
    expect(notify.mock.lastCall![0]).toBe("Maya in #general");
  });
});

/** A browser's notifications: those a page makes, and its service worker's. */
function installBrowser() {
  const pageNotes: { title: string; options: NotificationOptions & { renotify?: boolean } }[] = [];
  const closed: string[] = [];
  class FakeNotification {
    static permission: NotificationPermission = "granted";
    onclick: ((event: Event) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(
      readonly title: string,
      readonly options: NotificationOptions & { renotify?: boolean },
    ) {
      pageNotes.push({ title, options });
    }
    close() {
      closed.push(`page ${this.title}`);
      this.onclose?.();
    }
  }
  vi.stubGlobal("Notification", FakeNotification);
  const pushed = (title: string, tag: string, data: unknown) => ({
    title,
    tag,
    data,
    close: () => void closed.push(`pushed ${title}`),
  });
  const workerNotes = [
    pushed("Maya in #general", "c:C_GENERAL", {
      link: "https://chat.example/#/c/C_GENERAL/m/M1",
      about: [{ channelId: "C_GENERAL", seq: 1, threadRootId: null, broadcast: false }],
    }),
    pushed("Maya in #design", "c:C_DESIGN", {
      link: "https://chat.example/#/c/C_DESIGN/m/M7",
      about: [{ channelId: "C_DESIGN", seq: 7, threadRootId: null, broadcast: false }],
    }),
    pushed("Reminder: Maya in #general", "r:M1", { link: "https://chat.example/" }),
  ];
  const registration = {
    getNotifications: vi.fn(async (filter?: { tag?: string }) =>
      workerNotes.filter((note) => !filter?.tag || note.tag === filter.tag),
    ),
  };
  const getRegistration = vi.fn(async () => registration);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: Object.assign(new EventTarget(), { getRegistration }),
  });
  onTestFinished(() => {
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });
  return { pageNotes, closed, getRegistration };
}

describe("in a browser", () => {
  const about = (channelId: string, seq: number): NotificationAbout => ({
    channelId,
    seq,
    threadRootId: null,
    broadcast: false,
  });

  it("comes up again for a newer message in the conversation, sounding unless the app did", () => {
    const { pageNotes, closed } = installBrowser();
    const platform = webPlatform();
    platform.notify("Maya in #general", "lunch?", undefined, { tag: "sam@test c:C_GENERAL" });
    platform.notify("Maya in #general", "at one", undefined, {
      tag: "sam@test c:C_GENERAL",
      silent: true,
    });
    expect(pageNotes.map((note) => note.options.renotify)).toEqual([true, undefined]);
    // The first is closed and the second shown afresh, so it comes up on
    // screen though silent, which a replacement would not.
    expect(closed).toEqual(["page Maya in #general"]);
  });

  it("closes what the page showed and what the server pushed, once each is read", async () => {
    const { closed } = installBrowser();
    const platform = webPlatform();
    platform.notify("Maya in #general", "lunch?", undefined, {
      tag: "sam@test c:C_GENERAL",
      about: [about("C_GENERAL", 3)],
    });
    platform.notify("Maya in #design", "draft", undefined, {
      tag: "sam@test c:C_DESIGN",
      about: [about("C_DESIGN", 8)],
    });
    await vi.waitFor(() => expect(closed).toEqual([]));

    // #general was read on a phone, up to 3; #design not at all.
    platform.closeNotifications!((one) => one.channelId === "C_GENERAL" && one.seq <= 3);
    await vi.waitFor(() =>
      expect(closed.sort()).toEqual(["page Maya in #general", "pushed Maya in #general"]),
    );
  });

  it("closes the push about a conversation as the page tells of it itself", async () => {
    const { closed } = installBrowser();
    webPlatform().notify("Maya in #general", "at one", undefined, {
      tag: "sam@test c:C_GENERAL",
      replaces: "c:C_GENERAL",
    });
    await vi.waitFor(() => expect(closed).toEqual(["pushed Maya in #general"]));
  });
});
