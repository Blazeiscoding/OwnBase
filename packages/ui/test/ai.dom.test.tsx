import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { aiFor } from "@ownbase/client-core/ai";
import type { AiOn, AiSettings, AiSummary, Channel, Message, User } from "@ownbase/protocol";
import { ClientContext, OpenMessageContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { ConversationMenu } from "../src/components/ConversationHeader.js";
import { MessageItem } from "../src/components/MessageItem.js";
import { coverage, linkedText } from "../src/components/Summary.js";
import { noteUnreadFrom, showOriginal } from "../src/lib/ai.js";
import { held } from "./heldMessages.js";
import { pointAtMessage } from "./pointAt.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * AI with the workspace's own model (K30): its settings, the menu items that
 * exist only while it is on, a summary with links back to what it names, and
 * a message translated for one reader with Show original.
 */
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
const sam = person("U_SAM", "Sam Rivera", "owner");
const priya = person("U_PRIYA", "Priya Shah");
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
const message = (over: Partial<Message> = {}): Message => ({
  id: "M_ROOT",
  channelId: general.id,
  userId: priya.id,
  text: "¿Quién se encarga de la versión?",
  threadRootId: null,
  broadcast: false,
  seq: 7,
  createdAt: Date.UTC(2026, 11, 3, 9, 30),
  editedAt: null,
  nonce: null,
  replyCount: 2,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
  ...over,
});
const ON: AiOn = { summaries: true, translation: true, notes: false };

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  showOriginal("M_ROOT");
  noteUnreadFrom(general.id, null);
});

function workspace(ai: AiOn | null = ON) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  const root = message();
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [priya.id]: priya },
    channels: { [general.id]: general },
    memberships: { [general.id]: 9 },
    status: "online",
    workspaceName: "Rocket Team",
    ai,
    ...held({
      threadPages: {
        [root.id]: {
          channelId: general.id,
          root,
          hasMoreOlder: false,
          hasMoreNewer: false,
          loading: false,
          loaded: true,
          error: null,
        },
      },
      threads: { [root.id]: [] },
    }),
  });
  vi.spyOn(client.history, "loadThread").mockResolvedValue(undefined);
  return { client, root, user: userEvent.setup() };
}

const openMessage = vi.fn();
function tree(client: WorkspaceClient, children: React.ReactNode) {
  return (
    <PlatformContext.Provider value={platform}>
      <ToastProvider>
        <ConfirmProvider>
          <ClientContext.Provider value={client}>
            <OpenMessageContext.Provider value={openMessage}>
              {children}
            </OpenMessageContext.Provider>
          </ClientContext.Provider>
        </ConfirmProvider>
      </ToastProvider>
    </PlatformContext.Provider>
  );
}
const wrap = (client: WorkspaceClient, children: React.ReactNode) => render(tree(client, children));

describe("Workspace settings, AI", () => {
  const kept: AiSettings = {
    enabled: false,
    address: null,
    model: "",
    keySaved: false,
    summaries: true,
    translation: true,
    transcriptionAddress: null,
    transcriptionModel: "",
  };

  async function open(settings = kept) {
    const { client, user } = workspace(null);
    vi.spyOn(aiFor(client), "settings").mockResolvedValue(settings);
    const save = vi.spyOn(aiFor(client), "save").mockImplementation(async (body) => ({
      enabled: body.enabled,
      address: body.address || null,
      model: body.model,
      keySaved: body.key === undefined ? settings.keySaved : body.key !== "",
      summaries: body.summaries,
      translation: body.translation,
      transcriptionAddress: body.transcriptionAddress || null,
      transcriptionModel: body.transcriptionModel ?? "",
    }));
    const test = vi
      .spyOn(aiFor(client), "test")
      .mockResolvedValue({ ok: true, reply: "Hello there." });
    wrap(client, <WorkspaceSettings onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
    await user.click(within(dialog).getByRole("tab", { name: "AI" }));
    await within(dialog).findByRole("radio", { name: /^Off/ });
    return { client, dialog, user, save, test };
  }

  it("is off to start, and turned on names where messages will go before anything is sent", async () => {
    const { dialog, user, save, test } = await open();
    expect(within(dialog).getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(within(dialog).queryByLabelText("Address")).toBeNull();

    await user.click(within(dialog).getByRole("radio", { name: /^On/ }));
    const address = within(dialog).getByLabelText("Address");
    await user.type(address, "http://localhost:11434/v1");
    expect(address).toHaveAccessibleDescription(
      expect.stringContaining(
        "Messages people summarise or translate are sent to localhost:11434. Nothing is sent until someone asks.",
      ),
    );
    await user.type(within(dialog).getByLabelText("Model"), "llama3.2");
    // No key is asked for: Ollama needs none.
    expect(within(dialog).getByLabelText("Key")).toHaveValue("");

    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    expect(test).toHaveBeenCalledWith({ address: "http://localhost:11434/v1", model: "llama3.2" });
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "It works. The model said: “Hello there.”",
    );
    expect(await accessibilityProblems(dialog)).toEqual([]);

    await user.click(within(dialog).getByRole("checkbox", { name: /^Translation/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledWith({
      enabled: true,
      address: "http://localhost:11434/v1",
      model: "llama3.2",
      summaries: true,
      translation: false,
      transcriptionAddress: "",
      transcriptionModel: "",
    });
  });

  it("shows a saved key only as Saved, and replaces or removes it", async () => {
    const { dialog, user, save } = await open({
      ...kept,
      enabled: true,
      address: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      keySaved: true,
    });
    expect(within(dialog).queryByLabelText("Key")).toBeNull();
    expect(within(dialog).getByText("Saved")).toBeVisible();

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(within(dialog).getByText("Removed when you save.")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ key: "" }));
    expect(await within(dialog).findByLabelText("Key")).toHaveValue("");

    await user.type(within(dialog).getByLabelText("Key"), "a-new-key-made-of-words");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ key: "a-new-key-made-of-words" }),
    );
    // The key's own "Saved", beside Replace: the window's saved note says
    // "Saved" too, for two seconds.
    const replace = await within(dialog).findByRole("button", { name: "Replace" });
    expect(within(replace.parentElement!).getByText("Saved")).toBeVisible();

    await user.click(replace);
    expect(within(dialog).getByLabelText("Key")).toHaveFocus();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("what exists only while AI is on", () => {
  const moreItems = async (user: ReturnType<typeof userEvent.setup>) => {
    pointAtMessage();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    const menu = await screen.findByRole("menu", { name: "More actions" });
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    await user.keyboard("{Escape}");
    return items;
  };

  it("offers Translate on someone else's message, never on your own, and nothing while off", async () => {
    const { client, root, user } = workspace();
    const { rerender } = wrap(client, <MessageItem message={root} compact={false} />);
    expect(await moreItems(user)).toContain("Translate");

    rerender(tree(client, <MessageItem message={{ ...root, userId: sam.id }} compact={false} />));
    expect(await moreItems(user)).not.toContain("Translate");

    act(() => client.store.setState({ ai: { summaries: true, translation: false, notes: false } }));
    rerender(tree(client, <MessageItem message={root} compact={false} />));
    expect(await moreItems(user)).not.toContain("Translate");

    act(() => client.store.setState({ ai: null }));
    expect(await moreItems(user)).not.toContain("Translate");
  });

  it("offers Summarise recent, or Summarise unread with unread, in the conversation's menu", async () => {
    const { client, user } = workspace();
    const onSummarise = vi.fn();
    wrap(
      client,
      <ConversationMenu
        channelId={general.id}
        isRoom
        onPins={vi.fn()}
        onFiles={vi.fn()}
        onDetails={vi.fn()}
        onSummarise={onSummarise}
      />,
    );
    const items = async () => {
      await user.click(screen.getByRole("button", { name: "Conversation options" }));
      const menu = await screen.findByRole("menu", { name: "Conversation options" });
      return {
        menu,
        names: within(menu)
          .getAllByRole("menuitem")
          .map((i) => i.textContent),
      };
    };

    let open = await items();
    expect(open.names).toContain("Summarise recent");
    await user.click(within(open.menu).getByRole("menuitem", { name: "Summarise recent" }));
    expect(onSummarise).toHaveBeenLastCalledWith(undefined);

    act(() => noteUnreadFrom(general.id, 5));
    open = await items();
    expect(open.names).not.toContain("Summarise recent");
    await user.click(within(open.menu).getByRole("menuitem", { name: "Summarise unread" }));
    expect(onSummarise).toHaveBeenLastCalledWith(5);

    act(() => client.store.setState({ ai: { summaries: false, translation: true, notes: false } }));
    open = await items();
    expect(open.names.some((name) => name?.startsWith("Summarise"))).toBe(false);
  });
});

describe("a summary", () => {
  const ids = { first: "M_FIRST", second: "M_SECOND" };
  const answer: AiSummary = {
    text: "*Release* moved to Friday [1]. Priya takes it [2], and [9] is made up.",
    sources: [
      { n: 1, messageId: ids.first, channelId: general.id, threadRootId: null },
      { n: 2, messageId: ids.second, channelId: general.id, threadRootId: null },
    ],
    messages: 12,
    people: 3,
    since: Date.UTC(2026, 11, 4, 9, 40),
    cut: false,
  };

  it("links what it names to those messages and leaves out numbers it was not given", () => {
    const text = linkedText(answer, "http://192.168.1.5:3080");
    expect(text).toBe(
      "*Release* moved to Friday <http://192.168.1.5:3080/#/c/C_GENERAL/m/M_FIRST|[1]>. Priya takes it <http://192.168.1.5:3080/#/c/C_GENERAL/m/M_SECOND|[2]>, and is made up.",
    );
    expect(coverage(answer, answer.since + 60_000)).toMatch(/^12 messages from 3 people since /);
    expect(coverage({ ...answer, messages: 1, people: 1, cut: true }, answer.since)).toMatch(
      /^1 message from 1 person since .*, the newest of more$/,
    );
  });
});

describe("a translated message", () => {
  it("shows the translation for this reader, and the original again", async () => {
    const { client, root, user } = workspace();
    let finish: (value: { text: string }) => void = () => {};
    const translate = vi
      .spyOn(aiFor(client), "translate")
      .mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    wrap(client, <MessageItem message={root} compact={false} />);

    pointAtMessage();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Translate" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Translating…");
    expect(translate).toHaveBeenCalledWith(root.id, 0);
    await act(async () => finish({ text: "Who is taking the release?" }));

    const row = screen.getByRole("article", { name: "Message from Priya Shah" });
    expect(within(row).getByText("Who is taking the release?")).toBeVisible();
    expect(within(row).queryByText(root.text)).toBeNull();
    expect(row).toHaveTextContent("Translated by the workspace's AI.");
    expect(await accessibilityProblems(row)).toEqual([]);

    await user.click(within(row).getByRole("button", { name: "Show original" }));
    expect(within(row).getByText(root.text)).toBeVisible();
    expect(row).not.toHaveTextContent("Translated");
  });
});
