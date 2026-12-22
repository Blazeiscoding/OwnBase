import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { AccountDialog } from "../src/components/AccountDialog.js";
import { Mrkdwn } from "../src/components/Mrkdwn.js";
import { Navigation } from "../src/lib/navigation.js";
import { startNotifications } from "../src/lib/notifications.js";
import type { Platform } from "../src/platform.js";
import { render } from "./render.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/** Keyword alerts (K11): the list in Account settings, the mark in a message, the notification. */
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
  vi.restoreAllMocks();
});

function workspace(keywords: string[] = []) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [maya.id]: maya },
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
    keywords,
  });
  return client;
}

const platform = (notify: Platform["notify"] = () => {}): Platform => ({
  kind: "desktop",
  storage: { get: async () => null, set: async () => {} },
  notify,
});

function settings(client: WorkspaceClient) {
  spyOnEndpoint(client.api, endpoints.listSessions).mockResolvedValue({ sessions: [] });
  render(
    <PlatformContext.Provider value={platform()}>
      <ClientContext.Provider value={client}>
        <AccountDialog onClose={() => {}} section="notifications" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return screen.getByRole("region", { name: "My keywords" });
}

describe("My keywords in Account settings", () => {
  it("adds several at once, without repeats, and saves them for the account", async () => {
    const user = userEvent.setup();
    const client = workspace(["release"]);
    const setKeywords = spyOnEndpoint(client.api, endpoints.setKeywords).mockImplementation(
      async ({ body: { keywords } }) => ({ keywords }),
    );
    const section = settings(client);
    expect(within(section).getByRole("list", { name: "Your keywords" })).toHaveTextContent(
      "release",
    );
    expect(await accessibilityProblems(section)).toEqual([]);

    const field = within(section).getByRole("textbox", { name: "Add keywords" });
    await user.type(field, " launch day, Release ,  ship it {Enter}");
    expect(setKeywords).toHaveBeenLastCalledWith({
      body: { keywords: ["release", "launch day", "ship it"] },
    });
    await waitFor(() => expect(field).toHaveValue(""));
    const list = within(section).getByRole("list", { name: "Your keywords" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["release", "launch day", "ship it"]);

    await user.click(within(list).getByRole("button", { name: "Remove launch day" }));
    expect(setKeywords).toHaveBeenLastCalledWith({ body: { keywords: ["release", "ship it"] } });
    await waitFor(() =>
      expect(within(section).queryByRole("button", { name: "Remove launch day" })).toBeNull(),
    );
  });
});

describe("a keyword in a message", () => {
  it("is marked where it stands as a whole word, whatever its case or accents", () => {
    const client = workspace(["release", "launch day"]);
    const { container } = render(
      <ClientContext.Provider value={client}>
        <Mrkdwn text="The *Réléase* is out, released on launch  day." users={{}} channels={{}} />
      </ClientContext.Provider>,
    );
    expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "Réléase",
      "launch  day",
    ]);
  });
});

describe("a keyword's notification", () => {
  it("names the keyword in its title", () => {
    const client = workspace(["release"]);
    const notify = vi.fn();
    const navigation = new Navigation(client, client.baseUrl, { channelId: null });
    const stop = startNotifications({
      client,
      navigation,
      platform: platform(notify),
      preview: () => "full",
      account: () => "sam@test",
      hear: () => {},
    });
    const message = {
      id: "M1",
      channelId: general.id,
      userId: maya.id,
      text: "The release is out",
      seq: 1,
      threadRootId: null,
      createdAt: 0,
      editedAt: null,
      reactions: [],
      files: [],
    } as unknown as Message;
    (client as unknown as { events: { emit: (...args: unknown[]) => void } }).events.emit(
      "message",
      message,
      { live: true },
    );
    expect(notify).toHaveBeenCalledWith(
      "Maya mentioned “release” in #general",
      "The release is out",
      expect.any(Function),
      expect.anything(),
    );
    stop();
  });
});
