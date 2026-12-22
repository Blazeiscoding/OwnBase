import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { Api, ApiError, WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { HostDialog } from "../src/components/HostDialog.js";
import { WorkspaceIcon } from "../src/components/WorkspaceIcon.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { useHostingStatus } from "../src/lib/hosting.js";
import { IconProblem } from "../src/lib/iconImage.js";
import { writeRoute } from "../src/lib/route.js";
import {
  cachedIconKey,
  forgetCachedIcon,
  useCachedWorkspaceIcons,
} from "../src/lib/workspaceIcon.js";
import type { HostingStatus, Platform } from "../src/platform.js";
import { hostingStub } from "./hostingStub.js";
import { accessibilityProblems } from "./accessibility.js";
import { AppNotices } from "./workspaceParts.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * The workspace's icon (UX-60): one part that shows it or the coloured
 * square, set in Workspace settings by the owner and admins, and shown in the
 * rail, on the join screen, in the saved workspaces and in hosting's lists.
 */

// jsdom has no canvas, so the picture's preparation is the browser's, stubbed here.
const prepared = vi.hoisted(() => ({ icon: vi.fn<(file: File) => Promise<Blob>>() }));
vi.mock("../src/lib/iconImage.js", async (original) => {
  const actual = await original<typeof import("../src/lib/iconImage.js")>();
  return { ...actual, prepareIcon: (file: File) => prepared.icon(file) };
});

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

function storage(stored: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(stored));
  return {
    values,
    get: vi.fn(async (key: string) => (values.get(key) ?? null) as never),
    set: vi.fn(async (key: string, value: unknown) => void values.set(key, value)),
  };
}
const platformWith = (store = storage()): Platform => ({
  kind: "web",
  storage: store,
  notify: () => {},
});

const clients: WorkspaceClient[] = [];
let objectUrls = 0;
let fetchIcon: ReturnType<typeof spyOnEndpoint<typeof endpoints.workspaceIcon>>;
Element.prototype.scrollIntoView ??= () => {};
beforeEach(() => {
  // jsdom makes no object URLs; each fetched icon gets a name of its own.
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => `blob:icon-${++objectUrls}`),
  });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  fetchIcon = spyOnEndpoint(Api.prototype, endpoints.workspaceIcon).mockImplementation(
    async () => new Blob(["picture"], { type: "image/webp" }),
  );
});
afterEach(() => {
  // Unmount before the globals go: vitest runs these hooks in reverse.
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  prepared.icon.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function client(
  self: User,
  state: { iconVersion?: string | null } = {},
  baseUrl = "http://127.0.0.1:9",
) {
  const workspace = new WorkspaceClient(baseUrl, "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: { [self.id]: self },
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    accessPolicy: "account_required",
    iconVersion: state.iconVersion ?? null,
  });
  return workspace;
}

/** Workspace settings on their own, for the owner, over stubbed calls. */
function settings(state: Parameters<typeof client>[1] = {}) {
  const workspace = client(person("U_SAM", "Sam Rivera", "owner"), state);
  const upload = spyOnEndpoint(Api.prototype, endpoints.setWorkspaceIcon).mockImplementation(
    async () => ({ iconVersion: "v-uploaded" }),
  );
  const remove = spyOnEndpoint(Api.prototype, endpoints.removeWorkspaceIcon).mockImplementation(
    async () => ({ iconVersion: null }),
  );
  render(
    <PlatformContext.Provider value={platformWith()}>
      <ClientContext.Provider value={workspace}>
        <ConfirmProvider>
          <WorkspaceSettings onClose={() => {}} />
        </ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
  const picker = within(dialog).queryByLabelText<HTMLInputElement>(
    "Choose a picture for the workspace icon",
  );
  return { client: workspace, dialog, picker, upload, remove, user: userEvent.setup() };
}

const picture = (type = "image/png", name = "logo.png") => new File(["a picture"], name, { type });

describe("WorkspaceIcon", () => {
  it("is the workspace's coloured square with its initial, hidden from screen readers, without an image", () => {
    const { container } = render(
      <>
        <WorkspaceIcon name="rocket team" size={36} className="rounded-xl" />
        <WorkspaceIcon name="Rocket Team" size={48} letters={2} />
      </>,
    );
    const [one, two] = [...container.children] as [HTMLElement, HTMLElement];
    expect(one).toHaveAttribute("data-drawn-text", "R");
    expect(one).toHaveAttribute("aria-hidden", "true");
    expect(one).toHaveClass("rounded-xl");
    expect(one.style.width).toBe("36px");
    expect(one.style.background).toContain("linear-gradient");
    expect(two).toHaveAttribute("data-drawn-text", "RT");
    expect(container.querySelector("img")).toBeNull();
  });

  it("is the image when there is one, and the square again if it will not load", () => {
    const { container } = render(
      <WorkspaceIcon name="Rocket Team" src="blob:icon" size={56} className="rounded-2xl" />,
    );
    const image = container.querySelector("img")!;
    expect(image).toHaveAttribute("src", "blob:icon");
    expect(image).toHaveAttribute("alt", "");
    expect(image).toHaveAttribute("aria-hidden", "true");
    expect(image).toHaveClass("rounded-2xl");
    expect(image).toHaveAttribute("width", "56");
    fireEvent.error(image);
    expect(container.querySelector("img")).toBeNull();
    expect(container.firstElementChild).toHaveAttribute("data-drawn-text", "R");
  });
});

describe("the icon in Workspace settings", () => {
  it("uploads a picture chosen from Upload icon, says Saved and shows it", async () => {
    const { dialog, picker, upload, client, user } = settings();
    expect(within(dialog).getByRole("heading", { name: "Workspace icon" })).toBeVisible();
    // No icon yet: the square, and nothing to remove.
    expect(within(dialog).queryByRole("button", { name: "Remove" })).toBeNull();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    // The button opens the system's picker, from the keyboard as from a touch.
    const opened = vi.spyOn(picker!, "click").mockImplementation(() => {});
    const button = within(dialog).getByRole("button", { name: "Upload icon" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(opened).toHaveBeenCalledTimes(1);

    const made = new Blob(["square"], { type: "image/webp" });
    prepared.icon.mockResolvedValue(made);
    const chosen = picture();
    await user.upload(picker!, chosen);
    expect(prepared.icon).toHaveBeenCalledWith(chosen);
    expect(upload).toHaveBeenCalledWith({ body: made });
    expect(await within(dialog).findByText("Saved")).toBeVisible();
    expect(client.state.iconVersion).toBe("v-uploaded");
    await waitFor(() =>
      expect(dialog.querySelector("section img")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:icon-/),
      ),
    );
    expect(fetchIcon).toHaveBeenCalledWith({ query: { v: "v-uploaded" } });
    expect(within(dialog).getByRole("button", { name: "Remove" })).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("says why a picture was refused beside the button, and keeps the icon it had", async () => {
    const { dialog, picker, upload, client, user } = settings({ iconVersion: "v-old" });
    const button = within(dialog).getByRole("button", { name: "Upload icon" });
    const cases: [() => void, string][] = [
      [
        () =>
          prepared.icon.mockRejectedValueOnce(
            new IconProblem("An SVG can't be an icon. Choose a PNG, JPEG or WebP picture."),
          ),
        "An SVG can't be an icon. Choose a PNG, JPEG or WebP picture.",
      ],
      [
        () => upload.mockRejectedValueOnce(new ApiError(415, "unsupported_icon_type")),
        "The server could not use that picture. Choose another PNG, JPEG or WebP.",
      ],
      [
        () => upload.mockRejectedValueOnce(new ApiError(413, "icon_too_large")),
        "That picture is too large for an icon. Choose a simpler one.",
      ],
      [
        () => upload.mockRejectedValueOnce(new ApiError(403, "admin_only")),
        "Only the workspace's owner and admins can change its icon.",
      ],
      [
        () => upload.mockRejectedValueOnce(new TypeError("Failed to fetch")),
        "The icon was not changed. Check your connection and try again.",
      ],
    ];
    for (const [fail, said] of cases) {
      prepared.icon.mockResolvedValue(new Blob(["square"], { type: "image/webp" }));
      fail();
      await user.upload(picker!, picture());
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(said);
      expect(button).toHaveAccessibleDescription(expect.stringContaining(said));
      expect(button).toHaveFocus();
      // Never left off: it can be pressed again at once.
      expect(button).not.toHaveAttribute("aria-disabled");
      expect(within(dialog).queryByText("Saved")).toBeNull();
    }
    expect(client.state.iconVersion).toBe("v-old");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});

/** The whole workspace, as `role`, on a wide screen. */
async function workspaceAs(
  role: User["role"],
  state: Parameters<typeof client>[1] = {},
  store = storage(),
) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const workspace = client(person("U_SAM", "Sam Rivera", role), state);
  writeRoute(workspace.baseUrl, { channelId: general.id, threadRootId: null }, "replace");
  vi.spyOn(workspace.history, "loadTimeline").mockResolvedValue();
  const platform = platformWith(store);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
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
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  // The screen checks saved workspace access first.
  const trigger = await screen.findByRole("button", { name: "Rocket Team, workspace menu" });
  return { client: workspace, trigger, user: userEvent.setup() };
}

describe("where the icon shows inside a workspace", () => {
  it("is in the rail beside the workspace's name, and changes when an admin changes it", async () => {
    const { client } = await workspaceAs("member", { iconVersion: "v-first" });
    const rail = screen.getByRole("group", { name: "Workspaces" });
    const current = within(rail).getByRole("button", { name: "Rocket Team" });
    await waitFor(() =>
      expect(current.querySelector("img")).toHaveAttribute(
        "src",
        expect.stringMatching(/^blob:icon-/),
      ),
    );
    const first = current.querySelector("img")!.getAttribute("src");
    // Another admin changes it: the event's version is fetched and shown.
    client.store.setState({ iconVersion: "v-second" });
    await waitFor(() => expect(current.querySelector("img")?.getAttribute("src")).not.toBe(first));
    // Removed: the coloured square with the initials.
    client.store.setState({ iconVersion: null });
    await waitFor(() => expect(current.querySelector("img")).toBeNull());
    expect(current.querySelector("[data-drawn-text]")).toHaveAttribute("data-drawn-text", "RT");
  });

  it("is set only by the owner and admins: a member has no way to Workspace settings", async () => {
    const { trigger, user } = await workspaceAs("member");
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "Workspace" });
    expect(within(menu).queryByRole("menuitem", { name: "Workspace settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload icon" })).toBeNull();
    cleanup();

    const admin = await workspaceAs("admin");
    await admin.user.click(admin.trigger);
    await admin.user.click(screen.getByRole("menuitem", { name: "Workspace settings" }));
    expect(await screen.findByRole("button", { name: "Upload icon" })).toBeVisible();
  });
});

describe("where the icon shows before signing in", () => {
  it("is read from this device for each saved workspace, and only as a picture it made", async () => {
    const store = storage({
      [cachedIconKey("http://a")]: {
        version: 1,
        iconVersion: "v1",
        image: "data:image/webp;base64,AAAA",
      },
      [cachedIconKey("http://b")]: {
        version: 1,
        iconVersion: "v1",
        image: "data:image/svg+xml;base64,PHN2Zz4=",
      },
      [cachedIconKey("http://c")]: { version: 2, image: "data:image/png;base64,AAAA" },
    });
    const platform = platformWith(store);
    const { result } = renderHook(() =>
      useCachedWorkspaceIcons(platform, ["http://a", "http://b", "http://c", "http://d"]),
    );
    await waitFor(() =>
      expect(result.current).toEqual({ "http://a": "data:image/webp;base64,AAAA" }),
    );
    await forgetCachedIcon(platform, "http://a");
    expect(store.set).toHaveBeenCalledWith(cachedIconKey("http://a"), null);
    await waitFor(() => expect(result.current).toEqual({}));
  });
});

describe("the icon of a workspace hosted on this computer", () => {
  type Hosting = NonNullable<Platform["hosting"]>;
  function Harness(props: { hosting: Hosting }) {
    const state = useHostingStatus(props.hosting);
    return (
      <HostDialog hosting={props.hosting} state={state} onClose={() => {}} onStarted={() => {}} />
    );
  }

  it("shows the running one's icon beside its name, and refuses anything but a picture", async () => {
    const hosting = hostingStub({
      status: vi.fn(async (): Promise<HostingStatus> => ({
        running: true,
        phase: "running",
        backgroundAvailable: true,
        workspaceName: "Rocket Team",
        folder: "w-rocket",
        port: 8543,
        lanUrls: ["192.168.1.20:8543"],
        iconVersion: "v-live",
      })),
      icon: vi.fn(async () => "data:image/webp;base64,AAAA"),
    });
    render(<Harness hosting={hosting} />);
    const name = await screen.findByText("Rocket Team");
    await waitFor(() =>
      expect(name.parentElement!.querySelector("img")).toHaveAttribute(
        "src",
        "data:image/webp;base64,AAAA",
      ),
    );
    cleanup();

    vi.mocked(hosting.icon!).mockResolvedValue("javascript:alert(1)");
    vi.mocked(hosting.status).mockResolvedValue({
      running: true,
      phase: "running",
      backgroundAvailable: true,
      workspaceName: "Rocket Team",
      folder: "w-rocket",
      port: 8543,
      iconVersion: "v-other",
    });
    render(<Harness hosting={hosting} />);
    const again = await screen.findByText("Rocket Team");
    await waitFor(() => expect(hosting.icon).toHaveBeenCalledTimes(2));
    expect(again.parentElement!.querySelector("img")).toBeNull();
  });
});
