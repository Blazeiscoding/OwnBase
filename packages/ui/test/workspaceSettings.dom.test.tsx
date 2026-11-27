import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { AccessPolicy, Channel, ServerToClient, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { AppNotices } from "./workspaceParts.js";

/**
 * Workspace settings (UX-60): the workspace's name and who may join, for its
 * owner and admins, in a window of its own.
 */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: id.toLowerCase(),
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
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
// jsdom lays nothing out, so it has nothing to scroll into view.
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  // Unmount before the globals go: vitest runs these hooks in reverse.
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function client(self: User, state: { accessPolicy?: AccessPolicy | null; others?: User[] } = {}) {
  const workspace = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: Object.fromEntries([self, ...(state.others ?? [])].map((u) => [u.id, u])),
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: state.accessPolicy === undefined ? "account_required" : state.accessPolicy,
  });
  return workspace;
}

/** The window on its own, over a client whose admin calls answer from stubs. */
function page(
  options: Parameters<typeof client>[1] & { hostedHere?: boolean; role?: User["role"] } = {},
) {
  const workspace = client(person("U_SAM", "Sam Rivera", options.role ?? "owner"), options);
  const rename = vi
    .spyOn(workspace.api, "renameWorkspace")
    .mockImplementation(async (name) => ({ workspaceName: name.trim() }));
  const choose = vi
    .spyOn(workspace.api, "setAccessPolicy")
    .mockImplementation(async (accessPolicy) => ({ accessPolicy }));
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <ConfirmProvider>
          <WorkspaceSettings onClose={() => {}} hostedHere={options.hostedHere} />
        </ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
  return { client: workspace, dialog, rename, choose, user: userEvent.setup() };
}

/** The whole workspace, as `role`, to find where the window opens from. */
async function workspaceAs(role: User["role"]) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const self = person("U_SAM", "Sam Rivera", role);
  const workspace = client(self);
  writeRoute(workspace.baseUrl, { channelId: general.id, threadRootId: null }, "replace");
  vi.spyOn(workspace, "loadTimeline").mockResolvedValue();
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <ToastProvider>
          <ConfirmProvider>
            <AppNotices>
              <WorkspaceScreen
                client={workspace}
                platform={platform}
                onLeaveWorkspace={() => {}}
                onSignedOut={() => {}}
              />
            </AppNotices>
          </ConfirmProvider>
        </ToastProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const user = userEvent.setup();
  // The screen checks saved workspace access first.
  const trigger = await screen.findByRole("button", { name: "Rocket Team, workspace menu" });
  await user.click(trigger);
  const menu = screen.getByRole("menu", { name: "Workspace" });
  return { menu, user, workspace };
}

describe("where Workspace settings opens", () => {
  it("is in the workspace menu for the owner and admins, and opens as a window, as Account settings does", async () => {
    const { menu, user } = await workspaceAs("admin");
    await user.click(within(menu).getByRole("menuitem", { name: "Workspace settings" }));
    const settings = await screen.findByRole("dialog", { name: "Workspace settings" });
    expect(await within(settings).findByLabelText("Workspace name")).toHaveValue("Rocket Team");
    expect(settings).toHaveClass("settings-window", "dialog-surface", "animate-pop-in");
    expect(within(settings).getAllByRole("button", { name: "Close" })).toHaveLength(1);
    // A place of its own: the address names it, so Back closes it and a reload reopens it.
    expect(window.location.hash).toMatch(/\/d\/workspace$/);
  });

  it("closes, saying why, when another admin makes this one a member while it is open", async () => {
    const { menu, user, workspace } = await workspaceAs("admin");
    await user.click(within(menu).getByRole("menuitem", { name: "Workspace settings" }));
    const settings = await screen.findByRole("dialog", { name: "Workspace settings" });
    await user.type(await within(settings).findByLabelText("Workspace name"), " and friends");
    act(() => workspace.store.setState({ self: { ...workspace.state.self!, role: "member" } }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Workspace settings" })).toBeNull(),
    );
    expect(
      await screen.findByText("You are no longer an admin, so Workspace settings closed."),
    ).toBeTruthy();
    expect(window.location.hash).not.toMatch(/\/d\/workspace$/);
  });

  it("is not offered to a member or a guest", async () => {
    for (const role of ["member", "guest"] as const) {
      const { menu } = await workspaceAs(role);
      expect(within(menu).queryByRole("menuitem", { name: "Workspace settings" })).toBeNull();
      cleanup();
    }
  });
});

describe("the workspace's name", () => {
  it("checks on Save, saying what is missing under the field, and keeps a good one", async () => {
    const { dialog, rename, user, client } = page();
    const field = within(dialog).getByLabelText("Workspace name");
    const save = within(dialog).getByRole("button", { name: "Save" });
    await user.clear(field);
    // Never off until something is typed: sent empty, it says why.
    expect(save).toBeEnabled();
    await user.click(save);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give the workspace a name.");
    expect(field).toHaveAccessibleDescription(/Give the workspace a name/);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
    expect(rename).not.toHaveBeenCalled();

    await user.type(field, "  Blue Team ");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    await user.click(save);
    expect(rename).toHaveBeenCalledWith("Blue Team");
    expect(await within(dialog).findByText("Saved")).toBeVisible();
    expect(field).toHaveValue("Blue Team");
    expect(client.state.workspaceName).toBe("Blue Team");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("puts a refusal from the server under the field", async () => {
    const { dialog, rename, user } = page();
    rename.mockRejectedValueOnce(new ApiError(400, "invalid_request"));
    const field = within(dialog).getByLabelText("Workspace name");
    await user.clear(field);
    await user.type(field, "Blue Team");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "A workspace name has 1 to 80 characters, without tabs or line breaks.",
    );
    expect(field).toHaveFocus();
    expect(within(dialog).queryByText("Saved")).toBeNull();
  });

  it("follows a rename made elsewhere until something is typed", async () => {
    const { dialog, client, user } = page();
    const field = within(dialog).getByLabelText("Workspace name");
    client.store.setState({ workspaceName: "Green Team" });
    await waitFor(() => expect(field).toHaveValue("Green Team"));
    await user.type(field, "!");
    client.store.setState({ workspaceName: "Red Team" });
    // The page still names the workspace as it is now.
    await waitFor(() => expect(within(dialog).getByText("Red Team")).toBeVisible());
    expect(field).toHaveValue("Green Team!");
  });
});

describe("a save the server could not finish", () => {
  it("says the server had a problem, not that the connection did", async () => {
    const { dialog, rename, user } = page();
    rename.mockRejectedValueOnce(new ApiError(500, "internal"));
    const field = within(dialog).getByLabelText("Workspace name");
    await user.clear(field);
    await user.type(field, "Blue Team");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not rename the workspace. The workspace's server ran into a problem. Try again in a moment.",
    );
  });

  it("says the same when choosing who can join meets one", async () => {
    const { dialog, choose, user } = page();
    choose.mockRejectedValueOnce(new ApiError(503, "http_error"));
    await user.click(within(dialog).getByRole("tab", { name: "Who can join" }));
    await user.click(await within(dialog).findByRole("radio", { name: /People with an invite/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Who can join was not changed. The workspace's server ran into a problem. Try again in a moment.",
    );
  });

  it("still says to check the connection when the server never answered", async () => {
    const { dialog, rename, user } = page();
    rename.mockRejectedValueOnce(new ApiError(0, "network_error"));
    const field = within(dialog).getByLabelText("Workspace name");
    await user.clear(field);
    await user.type(field, "Blue Team");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not rename the workspace. Check your connection and try again.",
    );
  });
});

describe("two admins renaming at once", () => {
  it("says who renamed it while the name was being edited, and saves on the next Save", async () => {
    const priya = person("U_PRIYA", "Priya Shah", "admin");
    const { dialog, client, rename, user } = page({ others: [priya] });
    const field = within(dialog).getByLabelText("Workspace name");
    await user.clear(field);
    await user.type(field, "Blue Team");
    act(() =>
      (client as unknown as { handleServerMessage(m: ServerToClient): void }).handleServerMessage({
        type: "ephemeral",
        event: { type: "workspace.renamed", workspaceName: "Green Team", by: priya.id },
      }),
    );
    const save = within(dialog).getByRole("button", { name: "Save" });
    await user.click(save);
    expect(rename).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Priya Shah renamed this workspace to Green Team while you were editing. Save again to use your name instead.",
    );
    expect(field).toHaveValue("Blue Team");

    await user.click(save);
    expect(rename).toHaveBeenCalledWith("Blue Team");
    expect(await within(dialog).findByText("Saved")).toBeVisible();
  });
});

describe("who can join", () => {
  async function joining(options: Parameters<typeof page>[0] = {}) {
    const opened = page(options);
    await opened.user.click(within(opened.dialog).getByRole("tab", { name: "Who can join" }));
    return opened;
  }

  it("offers the three rules plainly, and saves one the moment it is chosen", async () => {
    const { dialog, choose, user, client } = await joining();
    const group = within(dialog).getByRole("group", { name: "Who can join" });
    const rules = within(group).getAllByRole("radio");
    expect(rules.map((rule) => rule.getAttribute("value"))).toEqual([
      "invite_only",
      "account_required",
      "guest_allowed",
    ]);
    expect(
      within(group).getByRole("radio", { name: /Anyone who creates an account/ }),
    ).toBeChecked();
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();

    await user.click(within(group).getByRole("radio", { name: /People with an invite/ }));
    expect(choose).toHaveBeenCalledWith("invite_only");
    expect(await within(dialog).findByText("Saved")).toBeVisible();
    expect(within(group).getByRole("radio", { name: /People with an invite/ })).toBeChecked();
    expect(client.state.accessPolicy).toBe("invite_only");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("goes back to what the workspace has when the change is refused, and says so", async () => {
    const { dialog, choose, user } = await joining();
    choose.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const group = within(dialog).getByRole("group", { name: "Who can join" });
    await user.click(within(group).getByRole("radio", { name: /Anyone, guests included/ }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Who can join was not changed.",
    );
    expect(
      within(group).getByRole("radio", { name: /Anyone who creates an account/ }),
    ).toBeChecked();
    expect(within(dialog).queryByText("Saved")).toBeNull();
  });

  it("warns that leaving guests allowed signs guests out, and asks first when there are any", async () => {
    const guest = person("U_VIC", "Vic", "guest");
    const { dialog, choose, user } = await joining({
      accessPolicy: "guest_allowed",
      others: [guest],
    });
    expect(dialog).toHaveTextContent(
      "Choosing either of the other options signs every guest out right away. Nobody new can join as a guest.",
    );
    const group = within(dialog).getByRole("group", { name: "Who can join" });

    await user.click(within(group).getByRole("radio", { name: /People with an invite/ }));
    let ask = await screen.findByRole("dialog", { name: "Sign every guest out?" });
    expect(ask).toHaveTextContent("A guest has joined this workspace.");
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(choose).not.toHaveBeenCalled();
    expect(within(group).getByRole("radio", { name: /Anyone, guests included/ })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: /People with an invite/ }));
    ask = await screen.findByRole("dialog", { name: "Sign every guest out?" });
    await user.click(within(ask).getByRole("button", { name: "Sign guests out" }));
    await waitFor(() => expect(choose).toHaveBeenCalledWith("invite_only"));
    expect(await within(dialog).findByText("Saved")).toBeVisible();
  });

  it("does not ask when no guest has joined", async () => {
    const { dialog, choose, user } = await joining({ accessPolicy: "guest_allowed" });
    const group = within(dialog).getByRole("group", { name: "Who can join" });
    await user.click(within(group).getByRole("radio", { name: /Anyone who creates an account/ }));
    expect(choose).toHaveBeenCalledWith("account_required");
    expect(screen.queryByRole("dialog", { name: "Sign every guest out?" })).toBeNull();
  });

  it("says Manage hosting has the same setting, where this computer hosts it", async () => {
    const { dialog } = await joining({ hostedHere: true });
    expect(dialog).toHaveTextContent(
      "While the public link is open, Manage hosting shows this same setting and can change it.",
    );
  });
});

describe("a copy to download (P4)", () => {
  const making = { id: "copy-1", state: "making" as const, startedAt: Date.now() };
  const ready = {
    id: "copy-1",
    state: "ready" as const,
    startedAt: Date.now(),
    bytes: 3 * 1024 * 1024,
    expiresAt: Date.now() + 3600_000,
  };

  /** Workspace settings for `role`, on a server that makes copies unless told otherwise. */
  function copyPage(role: User["role"] = "owner", options: { copies?: boolean } = {}) {
    const workspace = client(person("U_SAM", "Sam Rivera", role));
    const info = vi
      .spyOn(workspace.api, "serverInfo")
      .mockResolvedValue({ workspaceCopies: options.copies ?? true } as never);
    const current = vi.spyOn(workspace.api, "workspaceCopy").mockResolvedValue({ copy: null });
    const make = vi.spyOn(workspace.api, "makeWorkspaceCopy").mockResolvedValue({ copy: making });
    const url = vi
      .spyOn(workspace.api, "workspaceCopyUrl")
      .mockResolvedValue("http://127.0.0.1:9/api/admin/copy/copy-1?download=ticket");
    const downloadFile = vi.fn(async () => {});
    render(
      <PlatformContext.Provider value={{ ...platform, downloadFile }}>
        <ClientContext.Provider value={workspace}>
          <ConfirmProvider>
            <WorkspaceSettings onClose={() => {}} />
          </ConfirmProvider>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
    return { dialog, info, current, make, url, downloadFile, user: userEvent.setup() };
  }

  it("makes a copy for the owner, says when it is ready, and hands the download over", async () => {
    const { dialog, current, make, url, downloadFile, user } = copyPage();
    const section = await within(dialog).findByRole("region", { name: "Download a copy" });
    expect(section).toHaveTextContent("restore --from");
    current.mockResolvedValue({ copy: ready });
    await user.click(within(section).getByRole("button", { name: "Make a copy" }));
    expect(make).toHaveBeenCalledOnce();
    expect(within(section).getByRole("status")).toHaveTextContent("Making a copy.");
    // Asked after every two seconds while it is made.
    expect(
      await within(section).findByText(/Ready: 3\.0 MB/, undefined, { timeout: 4_000 }),
    ).toBeVisible();
    await user.click(within(section).getByRole("button", { name: "Download" }));
    expect(url).toHaveBeenCalledWith("copy-1");
    expect(downloadFile).toHaveBeenCalledWith(
      "http://127.0.0.1:9/api/admin/copy/copy-1?download=ticket",
    );
    expect(within(section).getByRole("status")).toHaveTextContent("Your download has started.");
    expect(within(section).getByRole("button", { name: "Make a new copy" })).toBeEnabled();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("says what the server said when there is no room for a copy", async () => {
    const { dialog, make, user } = copyPage();
    make.mockRejectedValueOnce(
      new ApiError(
        507,
        "not_enough_space",
        "A copy needs about 900 MB free on the server, and it has 12 MB.",
      ),
    );
    const section = await within(dialog).findByRole("region", { name: "Download a copy" });
    await user.click(within(section).getByRole("button", { name: "Make a copy" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent(
      "A copy needs about 900 MB free on the server, and it has 12 MB.",
    );
  });

  it("says a copy that failed failed, and offers another", async () => {
    const { dialog, current } = copyPage();
    current.mockResolvedValue({
      copy: { id: "copy-1", state: "failed", startedAt: 0, error: "No room left on the disk." },
    });
    const section = await within(dialog).findByRole("region", { name: "Download a copy" });
    await waitFor(() =>
      expect(within(section).getByRole("status")).toHaveTextContent(
        "The copy could not be made: No room left on the disk.",
      ),
    );
    expect(within(section).getByRole("button", { name: "Make a new copy" })).toBeVisible();
  });

  it("is not offered to an admin, or on a server that cannot make one", async () => {
    const admin = copyPage("admin");
    await screen.findByRole("region", { name: "Link previews" }).catch(() => {});
    expect(admin.info).not.toHaveBeenCalled();
    expect(within(admin.dialog).queryByRole("region", { name: "Download a copy" })).toBeNull();
    cleanup();
    const older = copyPage("owner", { copies: false });
    await waitFor(() => expect(older.info).toHaveBeenCalled());
    expect(older.current).not.toHaveBeenCalled();
    expect(within(older.dialog).queryByRole("region", { name: "Download a copy" })).toBeNull();
  });
});

describe("the welcome message (K26)", () => {
  async function welcome(kept = { enabled: false, text: "" }) {
    const opened = page();
    const read = vi.spyOn(opened.client.api, "welcomeMessage").mockResolvedValue({ welcome: kept });
    const keep = vi
      .spyOn(opened.client.api, "setWelcomeMessage")
      .mockImplementation(async (welcome) => ({ welcome }));
    await opened.user.click(within(opened.dialog).getByRole("tab", { name: "Welcome" }));
    await within(opened.dialog).findByRole("checkbox", {
      name: /Send each new member a welcome message/,
    });
    return { ...opened, read, keep };
  }

  it("is off and empty to start, and previews the words as the member will read them", async () => {
    const { dialog, user } = await welcome();
    const on = within(dialog).getByRole("checkbox", { name: /Send each new member/ });
    expect(on).not.toBeChecked();
    const preview = within(dialog).getByRole("group", { name: "Welcome message preview" });
    expect(preview).toHaveTextContent("Write a message to see how it reads.");

    await user.type(
      within(dialog).getByRole("textbox", { name: "Message" }),
      "Hi *there*, start in #general",
    );
    // Sent from the workspace, bold drawn, and #general a link to the channel.
    expect(preview).toHaveTextContent("Rocket Team");
    expect(within(preview).getByText("there").tagName).toBe("STRONG");
    expect(within(preview).getByText("#general")).toBeInTheDocument();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("needs words before it is turned on, then saves both", async () => {
    const { dialog, user, keep } = await welcome();
    await user.click(within(dialog).getByRole("checkbox", { name: /Send each new member/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Write the welcome message before turning it on.",
    );
    expect(keep).not.toHaveBeenCalled();
    const box = within(dialog).getByRole("textbox", { name: "Message" });
    expect(box).toHaveFocus();

    await user.type(box, "  Welcome aboard.  ");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(keep).toHaveBeenCalledWith({ enabled: true, text: "Welcome aboard." });
    await waitFor(() => expect(box).toHaveValue("Welcome aboard."));
  });

  it("shows what is kept, and says when the server refused", async () => {
    const { dialog, user, keep } = await welcome({ enabled: true, text: "Hello." });
    expect(within(dialog).getByRole("checkbox", { name: /Send each new member/ })).toBeChecked();
    expect(within(dialog).getByRole("textbox", { name: "Message" })).toHaveValue("Hello.");
    keep.mockRejectedValueOnce(new ApiError(403, "admin_only"));
    await user.click(within(dialog).getByRole("checkbox", { name: /Send each new member/ }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Only the workspace's owner and admins can change the welcome message.",
    );
  });
});
