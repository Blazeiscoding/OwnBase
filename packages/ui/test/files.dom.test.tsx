import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, SharedFile, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { FilesPanel } from "../src/components/FilesPanel.js";
import { Sidebar } from "../src/components/Sidebar.js";
import { ConversationMenu } from "../src/components/ConversationHeader.js";
import { AppNotices, renderPart } from "./workspaceParts.js";
import type { Panel } from "../src/lib/navigation.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * The file browser (E7): it lists what the server says, narrows by kind,
 * person, conversation and name, reads more, opens a picture, saves a
 * document, goes to the message, and is offered only where the server lists files.
 */
const person = (id: string, displayName: string): User => ({
  id,
  handle: displayName.split(" ")[0]!.toLowerCase(),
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
const room = (id: string, name: string): Channel => ({
  id,
  type: "public",
  name,
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
});
const sam = person("U_SAM", "Sam Rivera");
const priya = person("U_PRIYA", "Priya Shah");
const general = room("C_GENERAL", "general");
const design = room("C_DESIGN", "design");
const at = Date.UTC(2026, 9, 22, 9, 30);
const shared = (
  id: string,
  name: string,
  mime: string,
  over: Partial<SharedFile> = {},
): SharedFile => ({
  file: { id, name, mime, size: 2048, width: null, height: null },
  messageId: `M_${id}`,
  channelId: "C_DESIGN",
  threadRootId: null,
  userId: "U_PRIYA",
  sharedAt: at,
  ...over,
});
const mock = shared("F_MOCK", "mockup.png", "image/png");
const brief = shared("F_BRIEF", "brief.pdf", "application/pdf", {
  userId: "U_SAM",
  channelId: "C_GENERAL",
});

const clients: WorkspaceClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

function opened(
  pages: { files: SharedFile[]; nextCursor: string | null }[] = [],
  channelId?: string,
) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: sam,
    users: {
      U_SAM: sam,
      U_PRIYA: priya,
      U_GONE: { ...person("U_GONE", "Former Member"), deactivated: true },
    },
    channels: {
      C_GENERAL: general,
      C_DESIGN: design,
      // Private, and this person is not in it.
      C_BOARD: { ...room("C_BOARD", "board"), type: "private" },
    },
    memberships: { C_GENERAL: 0, C_DESIGN: 0 },
    status: "online",
  });
  const list = vi
    .spyOn(client.api, "listSharedFiles")
    .mockImplementation(async () => pages.shift() ?? { files: [mock, brief], nextCursor: null });
  vi.spyOn(client.files, "get").mockResolvedValue("blob:file");
  vi.spyOn(client.files, "peek").mockReturnValue("blob:file");
  const onJump = vi.fn();
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
  };
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <FilesPanel channelId={channelId} onClose={vi.fn()} onJump={onJump} />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { client, list, onJump, user: userEvent.setup() };
}

const panel = () => screen.getByRole("complementary", { name: "Files" });
const rows = () =>
  within(screen.getByRole("list", { name: "Files" }))
    .queryAllByRole("button", { name: /^(Open|Download) / })
    .map((button) => button.getAttribute("aria-label"));

describe("the file browser", () => {
  it("lists the files shared, newest first, each with who, where and when", async () => {
    const { list } = opened();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(list).toHaveBeenCalledWith({}, undefined, expect.any(AbortSignal));
    expect(rows()).toEqual([
      expect.stringMatching(/^Open mockup\.png, 2\.0 KB, from Priya Shah in #design, /),
      expect.stringMatching(/^Download brief\.pdf, 2\.0 KB, from Sam Rivera in #general, /),
    ]);
    expect(panel()).toHaveTextContent("Priya Shah in #design");
    expect(await accessibilityProblems(panel())).toEqual([]);
  });

  it("says a direct message's file came in a direct message, or went to the person", async () => {
    const dm: Channel = { ...room("C_DM", ""), type: "dm", memberIds: ["U_SAM", "U_PRIYA"] };
    const theirs = shared("F_THEIRS", "theirs.pdf", "application/pdf", { channelId: "C_DM" });
    const mine = shared("F_MINE", "mine.pdf", "application/pdf", {
      channelId: "C_DM",
      userId: "U_SAM",
    });
    const { client } = opened([{ files: [theirs, mine], nextCursor: null }]);
    client.store.setState((s) => ({ channels: { ...s.channels, C_DM: dm } }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()).toEqual([
      expect.stringMatching(
        /^Download theirs\.pdf, 2\.0 KB, from Priya Shah in a direct message, /,
      ),
      expect.stringMatching(/^Download mine\.pdf, 2\.0 KB, from Sam Rivera to Priya Shah, /),
    ]);
  });

  it("narrows by kind, person, conversation and name, and clears back", async () => {
    const { list, user } = opened([
      { files: [mock, brief], nextCursor: null },
      { files: [mock], nextCursor: null },
      { files: [mock], nextCursor: null },
      { files: [mock], nextCursor: null },
      { files: [], nextCursor: null },
    ]);
    await waitFor(() => expect(rows()).toHaveLength(2));
    // Voice messages and other sound have a kind of their own (K20).
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "All",
      "Images",
      "Documents",
      "Audio",
      "Other",
    ]);

    await user.click(screen.getByRole("tab", { name: "Images" }));
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({ kind: "image" }, undefined, expect.any(AbortSignal)),
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "From" }), "U_PRIYA");
    await user.selectOptions(screen.getByRole("combobox", { name: "In" }), "C_DESIGN");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        { kind: "image", userId: "U_PRIYA", channelId: "C_DESIGN" },
        undefined,
        expect.any(AbortSignal),
      ),
    );
    // Typing settles before the list is asked again, once for the words.
    const calls = list.mock.calls.length;
    await user.type(screen.getByRole("searchbox", { name: "Search files by name" }), "  zebra ");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        { kind: "image", userId: "U_PRIYA", channelId: "C_DESIGN", q: "zebra" },
        undefined,
        expect.any(AbortSignal),
      ),
    );
    expect(list.mock.calls.length).toBe(calls + 1);
    expect(await screen.findByText(/No files match/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({}, undefined, expect.any(AbortSignal)),
    );
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("combobox", { name: "From" })).toHaveValue("");
    expect(screen.getByRole("searchbox", { name: "Search files by name" })).toHaveValue("");
  });

  it("offers the conversations this person can read, and everyone", async () => {
    opened();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const options = (name: string) =>
      within(screen.getByRole("combobox", { name }))
        .getAllByRole("option")
        .map((o) => o.textContent);
    expect(options("From")).toEqual(["Anyone", "Priya Shah", "Sam Rivera (you)"]);
    expect(options("In")).toEqual(["Anywhere", "design", "general"]);
  });

  it("reads the list again when a listed conversation's messages change", async () => {
    const { client, list } = opened();
    await waitFor(() => expect(rows()).toHaveLength(2));
    const asked = list.mock.calls.length;
    // A conversation nothing here was shared in changes: nothing to read.
    client.store.setState((s) => ({ changedContent: { ...s.changedContent, C_OTHER: 1 } }));
    client.store.setState((s) => ({ changedContent: { ...s.changedContent, C_DESIGN: 1 } }));
    await waitFor(() => expect(list.mock.calls.length).toBe(asked + 1));
  });

  it("reads the next page from where the last ended", async () => {
    const { list, user } = opened([
      { files: [mock], nextCursor: "M_F_MOCK:F_MOCK" },
      { files: [brief], nextCursor: null },
    ]);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(list).toHaveBeenLastCalledWith({}, "M_F_MOCK:F_MOCK", expect.any(AbortSignal));
  });

  it("opens a picture in the viewer, saves anything else, and goes to the message", async () => {
    const { onJump, user } = opened();
    await waitFor(() => expect(rows()).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: /^Open mockup\.png/ }));
    expect(await screen.findByRole("dialog", { name: "Image mockup.png" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const saved = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await user.click(screen.getByRole("button", { name: /^Download brief\.pdf/ }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect((saved.mock.contexts[0] as HTMLAnchorElement).download).toBe("brief.pdf");

    await user.click(screen.getByRole("button", { name: "Show brief.pdf in conversation" }));
    expect(onJump).toHaveBeenCalledWith("C_GENERAL", "M_F_BRIEF");
  });

  it("starts in a conversation when its menu opens it, and can leave it", async () => {
    const { list, user } = opened([], "C_DESIGN");
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(
        { channelId: "C_DESIGN" },
        undefined,
        expect.any(AbortSignal),
      ),
    );
    expect(screen.getByRole("combobox", { name: "In" })).toHaveValue("C_DESIGN");
    await user.selectOptions(screen.getByRole("combobox", { name: "In" }), "");
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith({}, undefined, expect.any(AbortSignal)),
    );
  });

  it("says when nothing has been shared yet", async () => {
    opened([{ files: [], nextCursor: null }]);
    expect(await screen.findByText(/No files shared yet/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});

describe("the sidebar's Files row", () => {
  function sidebar(openPanel: Panel) {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    clients.push(client);
    client.store.setState({
      self: sam,
      users: { U_SAM: sam },
      channels: { C_GENERAL: general },
      memberships: { C_GENERAL: 0 },
      status: "online",
      workspaceName: "Rocket Team",
    });
    return renderPart(client, <Sidebar />, { channelId: general.id, state: { panel: openPanel } });
  }

  it("is there while Files is open, and opens every file again from a conversation's", async () => {
    const { panel } = sidebar({ kind: "files", channelId: general.id });
    await userEvent.setup().click(screen.getByRole("button", { name: /^Files/ }));
    expect(panel()).toEqual({ kind: "files" });
  });

  it("gives its place to a channel otherwise, as Drafts does (UX-20)", () => {
    sidebar({ kind: "saved" });
    expect(screen.queryByRole("button", { name: /^Files/ })).toBeNull();
  });
});

describe("a conversation's menu", () => {
  function menu(onFiles: () => void) {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    clients.push(client);
    client.store.setState({
      self: sam,
      users: { U_SAM: sam },
      channels: { C_DESIGN: design },
      memberships: { C_DESIGN: 0 },
      status: "online",
    });
    render(
      <AppNotices>
        <ClientContext.Provider value={client}>
          <ConversationMenu
            channelId="C_DESIGN"
            isRoom
            onPins={vi.fn()}
            onFiles={onFiles}
            onDetails={vi.fn()}
            onSummarise={vi.fn()}
          />
        </ClientContext.Provider>
      </AppNotices>,
    );
  }
  it("offers the files shared there", async () => {
    const onFiles = vi.fn();
    menu(onFiles);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Conversation options" }));
    await user.click(screen.getByRole("menuitem", { name: "Files" }));
    expect(onFiles).toHaveBeenCalled();
  });
});
