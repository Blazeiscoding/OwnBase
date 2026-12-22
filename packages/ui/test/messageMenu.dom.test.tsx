import { describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, Message, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageItem } from "../src/components/MessageItem.js";
import { ForwardHost } from "../src/components/ForwardHost.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { accessibilityProblems } from "./accessibility.js";
import { pointAtMessage } from "./pointAt.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const person = (id: string, displayName: string, role: User["role"] = "member"): User => ({
  id,
  handle: displayName.split(" ")[0]!.toLowerCase(),
  displayName,
  role,
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});

const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
};

const message: Message = {
  id: "M_1",
  channelId: "C_GENERAL",
  userId: "U_SAM",
  text: "Standup notes are in the doc.",
  threadRootId: null,
  broadcast: false,
  seq: 7,
  createdAt: 0,
  editedAt: null,
  nonce: null,
  replyCount: 0,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
};

/**
 * One message over a client that never connects. The menu is what a
 * touchscreen shows in place of the hover toolbar; jsdom applies no styles,
 * so both are in the document here.
 */
function messageFrom(author: User, self: User) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self,
    users: { [author.id]: author, [self.id]: self },
    channels: { C_GENERAL: general },
    status: "online",
  });
  const react = vi.spyOn(client.messages, "toggleReaction").mockResolvedValue(null);
  const onOpenThread = vi.fn();
  render(
    <ToastProvider>
      <ConfirmProvider>
        <PlatformContext.Provider value={platform}>
          <ClientContext.Provider value={client}>
            <ForwardHost>
              <MessageItem
                message={{ ...message, userId: author.id }}
                compact={false}
                onOpenThread={onOpenThread}
              />
            </ForwardHost>
          </ClientContext.Provider>
        </PlatformContext.Provider>
      </ConfirmProvider>
    </ToastProvider>,
  );
  return { client, react, onOpenThread, user: userEvent.setup() };
}

const sam = person("U_SAM", "Sam Rivera");
const priya = person("U_PRIYA", "Priya Shah");

async function openMenu(user: ReturnType<typeof userEvent.setup>, author: string) {
  await user.click(screen.getByRole("button", { name: `Actions for message from ${author}` }));
  return screen.getByRole("menu", { name: `Actions for message from ${author}` });
}

describe("a message's menu", () => {
  it("names every action the toolbar offers, and only those this person may take", async () => {
    const { user } = messageFrom(sam, sam);
    const menu = await openMenu(user, "Sam Rivera");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Reply",
      "Reply in thread",
      "Add a reaction…",
      "Copy text",
      "Copy link to message",
      "Forward…",
      "Save for later",
      "Remind me about this…",
      "Mark unread from this message",
      "Pin to channel",
      "Edit message",
      "Delete message",
    ]);
    expect(await accessibilityProblems(menu)).toEqual([]);
  });

  it("does what each item names", async () => {
    const { client, user, onOpenThread } = messageFrom(sam, sam);
    const pin = vi.spyOn(client.messages, "togglePin").mockResolvedValue(null);
    const save = vi.spyOn(client.messages, "toggleSaved").mockResolvedValue(null);

    await user.click(within(await openMenu(user, "Sam Rivera")).getByText("Reply in thread"));
    expect(onOpenThread).toHaveBeenCalledWith("M_1");
    await user.click(within(await openMenu(user, "Sam Rivera")).getByText("Pin to channel"));
    expect(pin).toHaveBeenCalledOnce();
    await user.click(within(await openMenu(user, "Sam Rivera")).getByText("Save for later"));
    expect(save).toHaveBeenCalledWith("M_1", true);
    // Editing opens in place, with the cursor in the editor, once it has loaded.
    await user.click(within(await openMenu(user, "Sam Rivera")).getByText("Edit message"));
    expect(await screen.findByRole("textbox", { name: "Edit message" })).toHaveFocus();
  });
});

describe("adding a reaction", () => {
  it("finds any emoji from the menu, and reacts with it", async () => {
    const { react, user } = messageFrom(sam, sam);
    await user.click(within(await openMenu(user, "Sam Rivera")).getByText("Add a reaction…"));
    // The picker loads on first use.
    const picker = await screen.findByRole("dialog", { name: "Add a reaction" });
    expect(await accessibilityProblems(picker)).toEqual([]);
    await user.type(within(picker).getByRole("combobox", { name: "Search emoji" }), "rocket");
    await user.click(within(picker).getByRole("option", { name: "Rocket" }));
    expect(react).toHaveBeenCalledWith(expect.objectContaining({ id: "M_1" }), "🚀");
    expect(screen.queryByRole("dialog", { name: "Add a reaction" })).not.toBeInTheDocument();
  });
});

describe("a message's reactions", () => {
  it("are read as who reacted, and say whether you did", async () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam, [priya.id]: priya },
      channels: { C_GENERAL: general },
      status: "online",
    });
    const react = vi.spyOn(client.messages, "toggleReaction").mockResolvedValue(null);
    render(
      <ToastProvider>
        <ConfirmProvider>
          <PlatformContext.Provider value={platform}>
            <ClientContext.Provider value={client}>
              <MessageItem
                message={{
                  ...message,
                  reactions: [
                    { emoji: "👍", userIds: [sam.id, priya.id] },
                    { emoji: "🎉", userIds: [priya.id] },
                  ],
                }}
                compact={false}
              />
            </ClientContext.Provider>
          </PlatformContext.Provider>
        </ConfirmProvider>
      </ToastProvider>,
    );
    const group = screen.getByRole("group", { name: "Reactions" });
    const mine = within(group).getByRole("button", {
      name: "👍 2 reactions, from Priya Shah and you",
    });
    expect(mine).toHaveAttribute("aria-pressed", "true");
    expect(
      within(group).getByRole("button", { name: "🎉 1 reaction, from Priya Shah" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(await accessibilityProblems(group)).toEqual([]);
    await userEvent.setup().click(mine);
    expect(react).toHaveBeenCalledWith(expect.objectContaining({ id: "M_1" }), "👍");
  });
});

describe("one key per action on a focused message", () => {
  it("edits, opens the thread, saves, pins, reacts and deletes your own message", async () => {
    const { client, onOpenThread, user } = messageFrom(sam, sam);
    const pin = vi.spyOn(client.messages, "togglePin").mockResolvedValue(null);
    const save = vi.spyOn(client.messages, "toggleSaved").mockResolvedValue(null);
    const unread = vi.spyOn(client.readMarks, "markUnread").mockImplementation(() => {});
    const remove = spyOnEndpoint(client.api, endpoints.deleteMessage).mockResolvedValue({
      ok: true,
    } as never);
    const row = screen.getByRole("article", { name: "Message from Sam Rivera" });
    act(() => row.focus());

    await user.keyboard("t");
    expect(onOpenThread).toHaveBeenCalledWith("M_1");
    await user.keyboard("a");
    expect(save).toHaveBeenCalledWith("M_1", true);
    await user.keyboard("p");
    expect(pin).toHaveBeenCalled();
    await user.keyboard("u");
    expect(unread).toHaveBeenCalledWith("C_GENERAL", 7);
    // With a modifier the key is someone else's: Ctrl+A, a browser shortcut.
    save.mockClear();
    await user.keyboard("{Control>}a{/Control}");
    expect(save).not.toHaveBeenCalled();

    await user.keyboard("r");
    expect(await screen.findByRole("dialog", { name: /reaction/i })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    act(() => row.focus());
    await user.keyboard("{Delete}");
    const ask = await screen.findByRole("dialog", { name: "Delete this message?" });
    await user.click(within(ask).getByRole("button", { name: "Delete" }));
    expect(remove).toHaveBeenCalledWith({ params: { id: "M_1" } });

    act(() => row.focus());
    await user.keyboard("e");
    expect(screen.getByRole("textbox", { name: /edit/i })).toHaveFocus();
  });

  it("does not edit or delete someone else's message", async () => {
    const { client, user } = messageFrom(priya, sam);
    const remove = spyOnEndpoint(client.api, endpoints.deleteMessage);
    act(() => screen.getByRole("article", { name: "Message from Priya Shah" }).focus());
    await user.keyboard("e{Delete}");
    expect(screen.queryByRole("textbox", { name: /edit/i })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("the toolbar's quick reactions", () => {
  it("say what they do and which one is already yours", async () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam, [priya.id]: priya },
      channels: { C_GENERAL: general },
      status: "online",
    });
    const react = vi.spyOn(client.messages, "toggleReaction").mockResolvedValue(null);
    render(
      <ToastProvider>
        <ConfirmProvider>
          <PlatformContext.Provider value={platform}>
            <ClientContext.Provider value={client}>
              <MessageItem
                message={{
                  ...message,
                  userId: priya.id,
                  reactions: [{ emoji: "👍", userIds: [sam.id, priya.id] }],
                }}
                compact={false}
              />
            </ClientContext.Provider>
          </PlatformContext.Provider>
        </ConfirmProvider>
      </ToastProvider>,
    );
    const row = pointAtMessage();
    const thumbs = screen.getByRole("button", { name: "React with 👍" });
    expect(thumbs).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "React with ❤️" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "React with 😂" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(await accessibilityProblems(row)).toEqual([]);
    await userEvent.setup().click(thumbs);
    expect(react).toHaveBeenCalledWith(expect.objectContaining({ id: "M_1" }), "👍");
  });
});
