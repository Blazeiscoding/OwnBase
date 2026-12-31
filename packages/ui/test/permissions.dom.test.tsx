import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import {
  endpoints,
  DEFAULT_WORKSPACE_PERMISSIONS,
  type Channel,
  type User,
  type WorkspacePermissions,
} from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ChannelDetailsDialog } from "../src/components/ChannelDetailsDialog.js";
import { Composer } from "../src/components/Composer.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { NewChannelDialog } from "../src/components/dialogs.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { QUEUED } from "./sendAnswers.js";
import { AppNotices } from "./workspaceParts.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Workspace permissions and announcement channels (K23): what the owner and
 * admins keep to themselves, and channels only their managers post in. The
 * app offers nothing the server would only refuse, and says why.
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
const general = room("C_GENERAL", "general");
const news = room("C_NEWS", "news", { whoCanPost: "managers" });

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
    users: { [maya.id]: maya, [sam.id]: sam },
    channels: { [general.id]: general, [news.id]: news },
    memberships: { [general.id]: 0, [news.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
    workspacePermissions: { ...DEFAULT_WORKSPACE_PERMISSIONS, ...permissions },
  });
  return workspace;
}

async function composer(
  self: User,
  permissions: Partial<WorkspacePermissions>,
  threadRootId?: string,
) {
  const workspace = client(self, permissions);
  const send = vi.spyOn(workspace, "send").mockReturnValue(QUEUED);
  const channelId = threadRootId ? news.id : general.id;
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <Composer channelId={channelId} threadRootId={threadRootId} placeholder="Message" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  await waitFor(() => expect(box).toBeEnabled());
  return { box, send, user: userEvent.setup() };
}

describe("@channel in the composer", () => {
  it("is refused in the box, words and all, while kept to owners and admins", async () => {
    const { box, send, user } = await composer(sam, { notifyChannel: "admins" });
    await user.type(box, "@chan");
    // The mention list's code arrives on its own, so Tab only once it shows.
    await screen.findByRole("listbox", { name: "Mentions" });
    await user.keyboard("{Tab}");
    await user.type(box, "lunch?{Enter}");
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Only owners and admins can notify the whole channel here. Remove @channel or @here to send this.",
    );
    expect(box).toHaveValue("@channel lunch?");
  });
});

describe("a reply in an announcement channel", () => {
  it("cannot also go to the channel from someone who does not manage it", async () => {
    await composer(sam, {}, "M_ROOT");
    expect(screen.queryByRole("checkbox", { name: "Also send to channel" })).toBeNull();
    cleanup();
    await composer(maya, {}, "M_ROOT");
    expect(screen.getByRole("checkbox", { name: "Also send to channel" })).toBeVisible();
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
  vi.spyOn(workspace.history, "loadTimeline").mockResolvedValue();
  spyOnEndpoint(workspace.api, endpoints.channelMembers).mockResolvedValue({
    memberIds: [maya.id, sam.id],
  });
  const { container } = render(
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
  return { container, workspace, user: userEvent.setup() };
}

describe("an announcement channel", () => {
  it("shows someone who only replies a line in place of the composer, and a megaphone", async () => {
    const { container } = await workspaceIn(sam, news.id);
    expect(
      await screen.findByText(
        "Only channel managers and admins post here. You can reply in threads.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message #news" })).toBeNull();
    const header = container.querySelector<HTMLElement>("header.channel-header")!;
    expect(within(header).getByRole("img", { name: "Announcement channel" })).toBeTruthy();
    const sidebar = screen.getByRole("navigation", { name: "Workspace navigation" });
    expect(within(sidebar).getByRole("img", { name: "Announcement channel" })).toBeTruthy();
  });
});

describe("New channel and Invite people", () => {
  it("are not offered to a member the workspace keeps them from", async () => {
    const { workspace, user } = await workspaceIn(sam, general.id);
    act(() =>
      workspace.store.setState({
        self: { ...sam, canInvite: true },
        workspacePermissions: {
          ...DEFAULT_WORKSPACE_PERMISSIONS,
          createPublicChannels: "admins",
          createPrivateChannels: "admins",
          invitePeople: "admins",
        },
      }),
    );
    await user.click(screen.getByRole("button", { name: "Rocket Team, workspace menu" }));
    const menu = screen.getByRole("menu", { name: "Workspace" });
    expect(within(menu).queryByRole("menuitem", { name: /Invite people/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "New channel" })).toBeNull();
  });

  it("offers only the kind of channel a member may create, saying why", async () => {
    const workspace = client(sam, { createPublicChannels: "admins" });
    const create = spyOnEndpoint(workspace.api, endpoints.createChannel).mockImplementation(
      async ({ body }) => ({ channel: { ...general, id: "C_NEW", ...body } }) as never,
    );
    render(
      <ClientContext.Provider value={workspace}>
        <NewChannelDialog onClose={() => {}} onCreated={() => {}} />
      </ClientContext.Provider>,
    );
    const dialog = within(screen.getByRole("dialog", { name: "New channel" }));
    expect(dialog.queryByRole("radio", { name: /Public/ })).toBeNull();
    expect(dialog.getByRole("radio", { name: /Private/ })).toBeChecked();
    expect(
      dialog.getByText("Only owners and admins can create public channels here."),
    ).toBeVisible();
    const user = userEvent.setup();
    await user.type(dialog.getByLabelText("Name"), "lunch");
    await user.click(dialog.getByRole("button", { name: "Create #lunch" }));
    expect(create).toHaveBeenCalledWith({
      body: expect.objectContaining({ type: "private", name: "lunch" }),
    });
  });
});

describe("Workspace settings, Permissions", () => {
  it("chooses who may do each, saved as chosen, and says how inviting works", async () => {
    const workspace = client(maya);
    const save = spyOnEndpoint(workspace.api, endpoints.setWorkspacePermissions).mockImplementation(
      async ({ body: patch }) => ({
        permissions: { ...workspace.state.workspacePermissions, ...patch },
      }),
    );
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
    const notify = within(dialog).getByRole("group", { name: "Use @channel and @here" });
    expect(within(notify).getByRole("radio", { name: "Everyone" })).toBeChecked();
    await user.click(within(notify).getByRole("radio", { name: "Owners and admins" }));
    expect(save).toHaveBeenCalledWith({ body: { notifyChannel: "admins" } });
    await waitFor(() => expect(workspace.state.workspacePermissions.notifyChannel).toBe("admins"));
    expect(within(notify).getByRole("radio", { name: "Owners and admins" })).toBeChecked();
    expect(await within(dialog).findByText("Saved")).toBeVisible();

    const invite = within(dialog).getByRole("group", { name: "Invite people to the workspace" });
    expect(invite).toHaveAccessibleDescription(
      /a member still needs your permission in People.*members cannot invite, whatever People says/,
    );
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

describe("Channel details, Who can post", () => {
  function details(self: User, channel: Channel) {
    const workspace = client(self);
    workspace.store.setState({ channels: { [channel.id]: channel } });
    spyOnEndpoint(workspace.api, endpoints.channelMembers).mockResolvedValue({
      memberIds: [maya.id, sam.id],
    });
    const update = spyOnEndpoint(workspace.api, endpoints.updateChannel).mockImplementation(
      async ({ body: patch }) => ({ channel: { ...channel, ...patch } }) as never,
    );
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

  it("is said, not offered, to someone who does not manage it", () => {
    const { dialog } = details(sam, news);
    expect(dialog.queryByRole("group", { name: "Who can post" })).toBeNull();
    expect(
      dialog.getByText("Channel managers and admins. Everyone can reply in threads."),
    ).toBeVisible();
  });
});
