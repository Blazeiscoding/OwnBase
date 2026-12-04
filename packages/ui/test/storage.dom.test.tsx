import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, MyStorageUsage, SharedFile, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { AccountDialog } from "../src/components/AccountDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * Storage where it belongs (F13): each person's own uploads in Account
 * settings, the whole workspace's numbers in Workspace settings for its
 * owner and admins.
 */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role,
  canInvite: role !== "member",
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const sam = person("U_SAM", "Sam", "member");
const ana = person("U_ANA", "Ana", "admin");
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: ana.id,
  archived: false,
  createdAt: 0,
  managerIds: [],
};
const upload = (n: number, size: number): SharedFile => ({
  file: {
    id: `F${n}`,
    name: `plan-${n}.pdf`,
    mime: "application/pdf",
    size,
    width: null,
    height: null,
  },
  messageId: `M${n}`,
  channelId: general.id,
  threadRootId: null,
  userId: sam.id,
  sharedAt: Date.UTC(2026, 10, 20 + n, 12),
});
const three: MyStorageUsage = {
  fileCount: 3,
  usedBytes: 3_500_000,
  largest: [upload(1, 2_000_000), upload(2, 1_000_000), upload(3, 500_000)],
  maxFileBytes: 10_000_000,
  workspaceRoom: null,
};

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
});

function client(self: User) {
  const workspace = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: { [sam.id]: sam, [ana.id]: ana },
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
  });
  vi.spyOn(workspace.api, "listSessions").mockResolvedValue({ sessions: [] });
  return workspace;
}

function wrap(workspace: WorkspaceClient, children: React.ReactNode) {
  return render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
}

function account(self: User, usage: MyStorageUsage) {
  const workspace = client(self);
  const mine = vi.spyOn(workspace.api, "myStorageUsage").mockResolvedValue(usage);
  const everyone = vi.spyOn(workspace.api, "storageUsage");
  const onOpenMessage = vi.fn();
  wrap(
    workspace,
    <AccountDialog onClose={() => {}} section="storage" onOpenMessage={onOpenMessage} />,
  );
  const dialog = screen.getByRole("dialog", { name: "Account settings" });
  return { workspace, dialog, mine, everyone, onOpenMessage, user: userEvent.setup() };
}

describe("Account settings, Your uploads", () => {
  it("shows a member their own files, largest first, and no workspace numbers", async () => {
    const { dialog, everyone, onOpenMessage, user } = account(sam, three);
    expect(within(dialog).getByRole("tab", { name: "Your uploads" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      await within(dialog).findByText("You've uploaded 3 files, 3.3 MB in all."),
    ).toBeVisible();
    const list = within(dialog).getByRole("list", { name: "Your largest files" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^plan-1\.pdf1\.9 MB · .+ · #general/),
      expect.stringMatching(/^plan-2\.pdf/),
      expect.stringMatching(/^plan-3\.pdf/),
    ]);
    expect(within(dialog).queryByText("Workspace attachment storage")).toBeNull();
    expect(within(dialog).queryByText(/limit|available/i)).toBeNull();
    expect(everyone).not.toHaveBeenCalled();

    await user.click(within(list).getByRole("button", { name: "Open plan-2.pdf" }));
    expect(onOpenMessage).toHaveBeenCalledWith(general.id, "M2");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("deletes a file's message after asking, and shows the list again", async () => {
    const { workspace, dialog, mine, user } = account(sam, three);
    const remove = vi.spyOn(workspace.api, "deleteMessage").mockResolvedValue({ ok: true });
    const list = await within(dialog).findByRole("list", { name: "Your largest files" });
    mine.mockResolvedValue({
      ...three,
      fileCount: 2,
      usedBytes: 1_500_000,
      largest: three.largest.slice(1),
    });
    await user.click(within(list).getByRole("button", { name: "Delete plan-1.pdf" }));
    const ask = await screen.findByRole("dialog", {
      name: "Delete the message with this file?",
    });
    expect(ask).toHaveTextContent(/plan-1\.pdf goes with the message you sent it in/);
    await user.click(within(ask).getByRole("button", { name: "Delete message" }));
    expect(remove).toHaveBeenCalledWith("M1");
    expect(
      await within(dialog).findByText("You've uploaded 2 files, 1.4 MB in all."),
    ).toBeVisible();
    await waitFor(() =>
      expect(within(dialog).queryByRole("button", { name: "Delete plan-1.pdf" })).toBeNull(),
    );
  });

  it("says so when there are none, and when the workspace runs out of room", async () => {
    account(sam, { ...three, fileCount: 0, usedBytes: 0, largest: [], workspaceRoom: "low" });
    expect(await screen.findByText("You have not uploaded any files yet.")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "This workspace is almost out of room for files.",
    );
    expect(screen.queryByRole("list", { name: "Your largest files" })).toBeNull();
  });
});

describe("Workspace settings, Storage", () => {
  it("shows an admin the whole workspace's numbers", async () => {
    const workspace = client(ana);
    vi.spyOn(workspace.api, "storageUsage").mockResolvedValue({
      usedBytes: 50_000_000,
      limitBytes: 100_000_000,
      availableBytes: 50_000_000,
      maxFileBytes: 10_000_000,
    });
    wrap(workspace, <WorkspaceSettings onClose={() => {}} />);
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Storage" }));
    expect(
      within(dialog).getByRole("heading", { name: "Workspace attachment storage" }),
    ).toBeVisible();
    expect(await within(dialog).findByText(/48 MB used · 95 MB limit/)).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});
