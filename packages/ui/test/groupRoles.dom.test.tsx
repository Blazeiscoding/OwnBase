import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import {
  DEFAULT_WORKSPACE_PERMISSIONS,
  type Channel,
  type User,
  type UserGroup,
  type WorkspacePermissions,
} from "@ownbase/protocol";
import { render } from "./render.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ChannelDetailsDialog } from "../src/components/ChannelDetailsDialog.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { GroupMention } from "../src/components/GroupMention.js";
import { GroupsDialog } from "../src/components/GroupsDialog.js";
import { ProfileDialog } from "../src/components/ProfileDialog.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { AppNotices } from "./workspaceParts.js";

/**
 * User groups as roles (K33): a permission or an announcement channel can
 * name groups, the composer line names them, a group has a colour and
 * default channels, and deleting one says what it takes away.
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
const maya = person("U_MAYA", "Maya", "owner");
const sam = person("U_SAM", "Sam", "member");
const ana = person("U_ANA", "Ana", "member");
const room = (id: string, name: string, over: Partial<Channel> = {}): Channel => ({
  id,
  type: "public",
  name,
  topic: "",
  description: "",
  creatorId: maya.id,
  archived: false,
  createdAt: 0,
  managerIds: [],
  ...over,
});
const leads: UserGroup = {
  id: "G_LEADS",
  handle: "leads",
  name: "Leads",
  description: "",
  memberIds: [ana.id],
  color: "teal",
};
const comms: UserGroup = {
  id: "G_COMMS",
  handle: "comms",
  name: "Comms",
  description: "",
  memberIds: [ana.id],
};
const general = room("C_GENERAL", "general");
const news = room("C_NEWS", "news", { whoCanPost: "managers", postGroups: [comms.id] });
const crit = room("C_CRIT", "design-crit");
const secret = room("C_SECRET", "secret", { type: "private" });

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
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function client(self: User, permissions: Partial<WorkspacePermissions> = {}) {
  const workspace = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: { [maya.id]: maya, [sam.id]: sam, [ana.id]: ana },
    channels: { [general.id]: general, [news.id]: news, [crit.id]: crit, [secret.id]: secret },
    memberships: { [general.id]: 0, [news.id]: 0, [crit.id]: 0 },
    userGroups: { [leads.id]: leads, [comms.id]: comms },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
    workspacePermissions: { ...DEFAULT_WORKSPACE_PERMISSIONS, ...permissions },
  });
  return workspace;
}

describe("Workspace settings, Permissions", () => {
  it("offers owners, admins and chosen groups, saved as groups are ticked", async () => {
    const workspace = client(maya);
    const save = vi
      .spyOn(workspace.api, "setWorkspacePermissions")
      .mockImplementation(async (patch) => ({
        permissions: { ...workspace.state.workspacePermissions, ...patch },
      }));
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={workspace}>
          <ConfirmProvider>
            <WorkspaceSettings onClose={() => {}} />
          </ConfirmProvider>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const user = userEvent.setup();
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Permissions" }));
    const create = within(dialog).getByRole("group", { name: "Create public channels" });
    const chosenGroups = within(create).getByRole("radio", {
      name: "Owners, admins and chosen groups",
    });
    await user.click(chosenGroups);
    // Nothing changes until a group is ticked.
    expect(save).not.toHaveBeenCalled();
    expect(chosenGroups).toBeChecked();
    const picker = within(create).getByRole("group", {
      name: "Groups that can create public channels",
    });
    await user.click(within(picker).getByRole("checkbox", { name: "@leads" }));
    expect(save).toHaveBeenCalledWith({ createPublicChannels: { groups: [leads.id] } });
    await waitFor(() =>
      expect(workspace.state.workspacePermissions.createPublicChannels).toEqual({
        groups: [leads.id],
      }),
    );
    expect(within(picker).getByRole("checkbox", { name: "@leads" })).toBeChecked();
    expect(chosenGroups).toBeChecked();

    // Unticking the last keeps it to owners and admins, with the choice still open.
    await user.click(within(picker).getByRole("checkbox", { name: "@leads" }));
    expect(save).toHaveBeenLastCalledWith({ createPublicChannels: "admins" });
    await waitFor(() =>
      expect(workspace.state.workspacePermissions.createPublicChannels).toBe("admins"),
    );
    expect(chosenGroups).toBeChecked();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("shows the groups a permission names when it opens", async () => {
    const workspace = client(maya, { notifyChannel: { groups: [comms.id] } });
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={workspace}>
          <ConfirmProvider>
            <WorkspaceSettings onClose={() => {}} />
          </ConfirmProvider>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Permissions" }));
    const notify = screen.getByRole("group", { name: "Use @channel and @here" });
    expect(
      within(notify).getByRole("radio", { name: "Owners, admins and chosen groups" }),
    ).toBeChecked();
    expect(within(notify).getByRole("checkbox", { name: "@comms" })).toBeChecked();
    expect(within(notify).getByRole("checkbox", { name: "@leads" })).not.toBeChecked();
  });
});

describe("Channel details, Who can post", () => {
  function details(self: User, channel: Channel) {
    const workspace = client(self);
    vi.spyOn(workspace.api, "channelMembers").mockResolvedValue({ memberIds: [maya.id, sam.id] });
    const update = vi
      .spyOn(workspace.api, "updateChannel")
      .mockImplementation(async (_id, patch) => ({ channel: { ...channel, ...patch } }) as never);
    render(
      <ToastProvider>
        <ClientContext.Provider value={workspace}>
          <ChannelDetailsDialog
            channelId={channel.id}
            onClose={() => {}}
            onLeft={() => {}}
            onOpenProfile={() => {}}
            onChangeParticipants={() => {}}
          />
        </ClientContext.Provider>
      </ToastProvider>,
    );
    return { dialog: within(screen.getByRole("dialog")), update, user: userEvent.setup() };
  }

  it("adds chosen groups, changing nothing until one is ticked", async () => {
    const { dialog, update, user } = details(maya, general);
    const who = dialog.getByRole("group", { name: "Who can post" });
    await user.click(
      within(who).getByRole("radio", { name: "Channel managers, admins and chosen groups" }),
    );
    expect(update).not.toHaveBeenCalled();
    const picker = within(who).getByRole("group", { name: "Groups that can post" });
    await user.click(within(picker).getByRole("checkbox", { name: "@leads" }));
    expect(update).toHaveBeenCalledWith(general.id, {
      whoCanPost: "managers",
      postGroups: [leads.id],
    });
  });

  it("clears the groups when only managers and admins are chosen", async () => {
    const { dialog, update, user } = details(maya, news);
    const who = dialog.getByRole("group", { name: "Who can post" });
    expect(
      within(who).getByRole("radio", { name: "Channel managers, admins and chosen groups" }),
    ).toBeChecked();
    expect(within(who).getByRole("checkbox", { name: "@comms" })).toBeChecked();
    await user.click(within(who).getByRole("radio", { name: "Channel managers and admins" }));
    expect(update).toHaveBeenCalledWith(news.id, { whoCanPost: "managers", postGroups: [] });
  });

  it("names the groups to someone who does not manage it", () => {
    const { dialog } = details(sam, news);
    expect(
      dialog.getByText("Channel managers, admins and @comms. Everyone can reply in threads."),
    ).toBeVisible();
  });
});

async function workspaceIn(self: User, channelId: string) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const workspace = client(self);
  writeRoute(workspace.baseUrl, { channelId, threadRootId: null }, "replace");
  vi.spyOn(workspace, "loadTimeline").mockResolvedValue();
  vi.spyOn(workspace.api, "channelMembers").mockResolvedValue({ memberIds: [maya.id, sam.id] });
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
  await screen.findByRole("button", { name: "Rocket Team, workspace menu" });
  return workspace;
}

describe("an announcement channel that names groups", () => {
  it("names them in place of the composer for someone outside them", async () => {
    await workspaceIn(sam, news.id);
    expect(
      await screen.findByText(
        "Only channel managers, admins and @comms post here. You can reply in threads.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message #news" })).toBeNull();
  });

  it("keeps the composer for someone in one", async () => {
    await workspaceIn(ana, news.id);
    expect(await screen.findByRole("textbox", { name: "Message #news" })).toBeVisible();
  });
});

describe("the Groups window", () => {
  function groupsWindow(permissions: Partial<WorkspacePermissions> = {}) {
    const workspace = client(maya, permissions);
    render(
      <ClientContext.Provider value={workspace}>
        <GroupsDialog onClose={() => {}} />
      </ClientContext.Provider>,
    );
    return { workspace, user: userEvent.setup() };
  }

  it("gives a new group a colour and default channels", async () => {
    const { workspace, user } = groupsWindow();
    const create = vi
      .spyOn(workspace, "createUserGroup")
      .mockResolvedValue({ ...leads, id: "G_NEW", handle: "design" });
    await user.click(screen.getByRole("button", { name: "New group" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Design");
    const colour = screen.getByRole("group", { name: "Colour" });
    expect(within(colour).getByRole("radio", { name: "No colour" })).toBeChecked();
    await user.click(within(colour).getByRole("radio", { name: "Purple" }));

    const add = screen.getByRole("combobox", { name: "Add a default channel" });
    // A private channel the admin is not in is not offered: they could not add anyone to it.
    expect(within(add).queryByRole("option", { name: /secret/ })).toBeNull();
    await user.selectOptions(add, crit.id);
    const chosen = screen.getByRole("list", { name: "Default channels" });
    expect(within(chosen).getByText("design-crit")).toBeVisible();
    expect(
      screen.getByText(/Leaving the group does not take anyone out of a channel/),
    ).toBeVisible();
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Make group" }));
    expect(create).toHaveBeenCalledWith({
      handle: "design",
      name: "Design",
      description: "",
      memberIds: [],
      color: "purple",
      channelIds: [crit.id],
    });
  });

  it("shows each group's colour beside its name", () => {
    groupsWindow();
    const row = screen.getByRole("button", { name: /Edit ?Leads/ });
    expect(row.querySelector('[data-group-color="teal"]')).not.toBeNull();
    const plain = screen.getByRole("button", { name: /Edit ?Comms/ });
    expect(plain.querySelector("[data-group-color]")).toBeNull();
  });

  it("says what deleting a group takes away before it does", async () => {
    const { workspace, user } = groupsWindow({ createPublicChannels: { groups: [comms.id] } });
    const remove = vi.spyOn(workspace, "deleteUserGroup").mockResolvedValue(null);
    await user.click(screen.getByRole("button", { name: "Actions for @comms" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete group" }));
    const ask = await screen.findByRole("dialog", { name: "Delete @comms?" });
    expect(ask).toHaveTextContent(
      "@comms can create public channels and post in #news. Deleting it takes that away.",
    );
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("a group's colour elsewhere", () => {
  it("shows on the profile card's list of groups", () => {
    const workspace = client(sam);
    render(
      <ClientContext.Provider value={workspace}>
        <ProfileDialog userId={ana.id} onClose={() => {}} onOpenDm={() => {}} />
      </ClientContext.Provider>,
    );
    const groups = screen.getByRole("region", { name: "Groups" });
    expect(within(groups).getByText("@comms")).toBeVisible();
    expect(within(groups).getByText("@leads")).toBeVisible();
    expect(groups.querySelectorAll("[data-group-color]")).toHaveLength(1);
  });

  it("shows as a dot on a group's mention chip, and not on one without", () => {
    const workspace = client(sam);
    render(
      <ClientContext.Provider value={workspace}>
        <p>
          <GroupMention group={leads} label="@leads" /> and{" "}
          <GroupMention group={comms} label="@comms" />
        </p>
      </ClientContext.Provider>,
    );
    const chip = screen.getByRole("button", { name: "@leads" });
    expect(chip.querySelector('[data-group-color="teal"]')).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "@comms" }).querySelector("[data-group-color]"),
    ).toBeNull();
  });
});
