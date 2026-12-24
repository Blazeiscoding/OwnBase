import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { Api, WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Invite, ServerInfo, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { InviteDialog } from "../src/components/InviteDialog.js";
import { JoinScreen } from "../src/screens/JoinScreen.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import type { HostingEntry } from "../src/components/HostingStatus.js";
import { writeRoute } from "../src/lib/route.js";
import type { HostingStatus, Platform } from "../src/platform.js";
import { hostingStub } from "./hostingStub.js";
import { accessibilityProblems } from "./accessibility.js";
import type { Navigation } from "../src/lib/navigation.js";
import { AppNotices } from "./workspaceParts.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Founding a workspace ends with inviting people (UX-42): the first account
 * lands on a link ready to copy, with what it takes to reach people elsewhere,
 * instead of an empty #general.
 */
const person = (id: string, role: User["role"]): User => ({
  id,
  handle: id.toLowerCase(),
  displayName: id,
  role,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
  canInvite: true,
});
const owner = person("U_OWNER", "owner");

const info: ServerInfo = {
  app: "ownbase",
  protocolVersion: 2,
  serverVersion: "0.0.0-test",
  workspaceName: "Rocket Team",
  userCount: 0,
  requiresInvite: false,
  accessPolicy: "account_required",
  workspaceCopies: false,
  iconVersion: null,
  requiresClaim: false,
};

const webPlatform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
const hosting: HostingStatus = {
  running: true,
  phase: "running",
  backgroundAvailable: true,
  workspaceName: "Rocket Team",
  port: 8543,
  lanUrls: ["192.168.1.20:8543"],
};
const desktopPlatform: Platform = {
  ...webPlatform,
  kind: "desktop",
  hosting: hostingStub({ status: async () => hosting }),
};

const madeInvite: Invite = {
  code: "WELC0ME1",
  createdBy: owner.id,
  createdAt: 0,
  expiresAt: null,
  maxUses: null,
  uses: 0,
  revokedAt: null,
  status: "active",
};

const clients: WorkspaceClient[] = [];
afterEach(() => {
  // Unmount before the globals go: the setup file's cleanup runs after this
  // hook, and a screen still mounting would reach for matchMedia without them.
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("creating an account", () => {
  async function signUp(serverInfo: ServerInfo, role: User["role"]) {
    spyOnEndpoint(Api.prototype, endpoints.serverInfo).mockResolvedValue(serverInfo);
    spyOnEndpoint(Api.prototype, endpoints.register).mockResolvedValue({
      token: "new-token",
      user: person("U_NEW", role),
    });
    const onConnected = vi.fn();
    render(
      <JoinScreen
        platform={webPlatform}
        savedServers={[]}
        autoProbe="http://127.0.0.1:9"
        onConnected={onConnected}
        onForget={() => {}}
      />,
    );
    await screen.findByRole("heading", { name: "Rocket Team" });
    const user = userEvent.setup();
    const create = screen.queryByRole("tab", { name: "Create account" });
    if (create) await user.click(create);
    await user.type(screen.getByLabelText("Username"), "olu");
    await user.type(screen.getByLabelText("Password"), "password123");
    // Nobody to join yet: the first account's button sets the workspace up.
    await user.click(
      screen.getByRole("button", {
        name: serverInfo.userCount === 0 ? "Create workspace" : "Join workspace",
      }),
    );
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    return onConnected;
  }

  it("says it founded the workspace when it is the first, so its owner", async () => {
    const onConnected = await signUp(info, "owner");
    expect(onConnected).toHaveBeenCalledWith(expect.objectContaining({ token: "new-token" }), {
      founded: true,
    });
  });
});

/** The owner's workspace, with #general on screen and no invites made yet. */
function ownersWorkspace() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const general: Channel = {
    id: "C_GENERAL",
    type: "public",
    name: "general",
    topic: "",
    description: "",
    creatorId: owner.id,
    archived: false,
    createdAt: 0,
  };
  const client = new WorkspaceClient("http://192.168.1.20:8543", "synthetic-test-token");
  clients.push(client);
  client.store.setState({
    self: owner,
    users: { [owner.id]: owner },
    workspaceId: "W_NEW",
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
  });
  writeRoute(client.baseUrl, { channelId: general.id, threadRootId: null }, "replace");
  vi.spyOn(client.history, "loadTimeline").mockResolvedValue();
  spyOnEndpoint(client.api, endpoints.listInvites).mockResolvedValue({ invites: [] });
  const create = spyOnEndpoint(client.api, endpoints.createInvite).mockResolvedValue({
    invite: madeInvite,
  });
  let navigation: Navigation | null = null;
  const screenOf = (props: { welcome?: boolean; hostingEntry?: HostingEntry }) => (
    <ConfirmProvider>
      <PlatformContext.Provider value={webPlatform}>
        <ClientContext.Provider value={client}>
          <AppNotices>
            <WorkspaceScreen
              client={client}
              platform={webPlatform}
              {...props}
              onNavigation={(now) => (navigation = now)}
              onLeaveWorkspace={() => {}}
              onSignedOut={() => {}}
            />
          </AppNotices>
        </ClientContext.Provider>
      </PlatformContext.Provider>
    </ConfirmProvider>
  );
  return { client, create, screenOf, navigation: () => navigation };
}

describe("the workspace a founder opens", () => {
  it("opens on inviting people, and Done leaves the workspace behind it", async () => {
    const { create, screenOf } = ownersWorkspace();
    render(screenOf({ welcome: true }));
    const welcome = await screen.findByRole("dialog", { name: "Invite your people" });
    expect(
      await within(welcome).findByText("http://192.168.1.20:8543/#/join/WELC0ME1"),
    ).toBeVisible();
    expect(create).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(within(welcome).getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Invite your people" })).toBeNull(),
    );
  });
});

describe("Manage hosting from Ctrl+K", () => {
  it("opens Manage hosting, or straight on Share on the internet", async () => {
    const { screenOf } = ownersWorkspace();
    const open = vi.fn();
    render(screenOf({ hostingEntry: { running: true, open } }));
    await screen.findByRole("textbox", { name: /Message/ });
    const user = userEvent.setup();

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("internet");
    await user.click(await screen.findByRole("option", { name: /Share on the internet/ }));
    expect(open).toHaveBeenLastCalledWith("internet");

    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("hosting");
    await user.click(await screen.findByRole("option", { name: /Manage hosting/ }));
    expect(open).toHaveBeenLastCalledWith();
  });
});

describe("the welcome step", () => {
  function welcome(baseUrl: string, platform: Platform, onShareOnline?: () => void) {
    const client = new WorkspaceClient(baseUrl, "test-token-not-a-credential");
    clients.push(client);
    client.store.setState({ self: owner, users: { [owner.id]: owner }, status: "online" });
    spyOnEndpoint(client.api, endpoints.listInvites).mockResolvedValue({ invites: [madeInvite] });
    spyOnEndpoint(client.api, endpoints.createInvite).mockResolvedValue({ invite: madeInvite });
    const onClose = vi.fn();
    render(
      <ConfirmProvider>
        <PlatformContext.Provider value={platform}>
          <ClientContext.Provider value={client}>
            <InviteDialog welcome onClose={onClose} onShareOnline={onShareOnline} />
          </ClientContext.Provider>
        </PlatformContext.Provider>
      </ConfirmProvider>,
    );
    return { dialog: screen.getByRole("dialog", { name: "Invite your people" }), onClose };
  }

  it("says a link on this network reaches only it, and where to share it further", async () => {
    const { dialog, onClose } = welcome("http://192.168.1.20:8543", desktopPlatform);
    expect(await within(dialog).findByText(/#\/join\/WELC0ME1$/)).toBeVisible();
    expect(dialog).toHaveTextContent(
      "Your workspace is ready. Send this link to the people you want in it, or let them scan the code with a phone.",
    );
    expect(dialog).toHaveTextContent(
      "This link works for people on the same network as this computer. To let people elsewhere join, choose Manage under the workspace's name and share the workspace on the internet.",
    );
    // Its one code is the link above; a list of one says nothing more.
    expect(within(dialog).queryByRole("list", { name: "Invite codes" })).toBeNull();
    expect(await accessibilityProblems(dialog)).toEqual([]);
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
