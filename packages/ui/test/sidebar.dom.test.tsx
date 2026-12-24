import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { Sidebar } from "../src/components/Sidebar.js";
import type { HostingEntry } from "../src/components/HostingStatus.js";
import type { OtherWorkspace } from "../src/components/WorkspaceRail.js";
import { statusUntil } from "../src/lib/status.js";
import { renderPart } from "./workspaceParts.js";
import { accessibilityProblems, drawnText } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const sam: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

/**
 * The sidebar over a workspace client that never connects. The workspace
 * screen passes People and Apps only to administrators.
 */
function sidebar(options: {
  admin: boolean;
  others?: OtherWorkspace[];
  railPlace?: number;
  /** The desktop app's way to Manage hosting. */
  hostingEntry?: HostingEntry;
}) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const self = { ...sam, role: options.admin ? ("admin" as const) : ("member" as const) };
  client.store.setState({
    self,
    users: { U_SAM: self },
    status: "online",
    workspaceName: "Rocket Team",
  });
  const calls: string[] = [];
  const parts = renderPart(client, <Sidebar />, {
    shell: {
      otherWorkspaces: options.others ?? [],
      railPlace: Math.min(options.railPlace ?? 0, options.others?.length ?? 0),
      onOpenWorkspace: (url) => calls.push(`open ${url}`),
      onLeaveWorkspace: () => calls.push("switch"),
      onSignedOut: () => calls.push("signed out"),
      hostingEntry: options.hostingEntry,
    },
  });
  // Where each press went: the dialog it opened.
  parts.navigation.store.subscribe((s, was) => {
    if (s.dialog !== was.dialog && s.dialog.kind !== "none") calls.push(s.dialog.kind);
  });
  return { calls, client, user: userEvent.setup() };
}

/** The menu on the workspace's name: bringing people in, running it, and moving elsewhere. */
async function workspaceMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Rocket Team, workspace menu" }));
  const menu = screen.getByRole("menu", { name: "Workspace" });
  return {
    menu,
    items: within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  };
}

/** The menu on your own name: your profile, settings, queued messages and help. */
async function accountMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /, your account$/ }));
  const menu = screen.getByRole("menu", { name: "Your account" });
  return {
    menu,
    items: within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  };
}

describe("the workspace menu", () => {
  it("offers administrators People, Apps and Workspace settings beside what everyone gets", async () => {
    const { user } = sidebar({ admin: true });
    const footer = document.querySelector("nav footer")!;
    // Words, not the symbols that used to stand in for them.
    expect(footer).not.toHaveTextContent(/[⚙⇄]/);
    const { menu, items } = await workspaceMenu(user);
    expect(items).toEqual([
      "Invite people",
      "People",
      "Groups",
      "Reported messages",
      "Apps and integrations",
      "Workspace settings",
      "Add or join a workspace…",
    ]);
    expect(await accessibilityProblems(menu)).toEqual([]);
  });

  it("offers members only what they can use", async () => {
    const { user } = sidebar({ admin: false });
    const { items } = await workspaceMenu(user);
    expect(items).toEqual(["Invite people", "Add or join a workspace…"]);
  });

  it("offers Manage hosting in the desktop app, or Host a workspace before anything is hosted", async () => {
    const open = vi.fn();
    const { user } = sidebar({ admin: false, hostingEntry: { running: false, open } });
    expect((await workspaceMenu(user)).items).toEqual([
      "Invite people",
      "Host a workspace",
      "Add or join a workspace…",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Host a workspace" }));
    expect(open).toHaveBeenCalledWith();
  });
});

describe("paused notifications", () => {
  it("stop saying so once the pause is over, with nothing else happening", () => {
    vi.useFakeTimers();
    try {
      const { client } = sidebar({ admin: false });
      const self = { ...client.state.self!, dndUntil: Date.now() + 5 * 60_000 };
      act(() => client.store.setState({ self, users: { U_SAM: self } }));
      expect(screen.getByText(/^Paused until/)).toBeVisible();
      act(() => void vi.advanceTimersByTime(4 * 60_000));
      expect(screen.getByText(/^Paused until/)).toBeVisible();
      act(() => void vi.advanceTimersByTime(2 * 60_000));
      expect(screen.queryByText(/^Paused until/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the account menu", () => {
  it("keeps what concerns only you apart from the workspace's", async () => {
    const { user } = sidebar({ admin: true });
    const { menu, items } = await accountMenu(user);
    // Whose it is, atop the items: the name and the handle people mention.
    expect(menu).toHaveTextContent(/Sam Rivera@samSet a status💬In a meeting/);
    expect(items).toEqual([
      // Each says how long it lasts.
      "💬In a meeting1 hour",
      "🎧Heads downToday",
      "🍜Out for lunch1 hour",
      "Set yourself away",
      "Profile and status",
      "Account settings",
      "Scheduled messages",
      "Keyboard shortcutsCtrl/",
      "Diagnostics",
      "Report a problem",
      // Where people look for it, not only at the foot of Settings > Security.
      "Sign out",
    ]);
    expect(await accessibilityProblems(menu)).toEqual([]);
  });

  it("signs out from the menu, after asking", async () => {
    const { calls, client, user } = sidebar({ admin: false });
    const signOut = vi.spyOn(client, "signOut").mockResolvedValue(null);
    await accountMenu(user);
    await user.click(screen.getByRole("menuitem", { name: "Sign out" }));
    const ask = await screen.findByRole("dialog", { name: "Sign out of this workspace?" });
    expect(signOut).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(calls).toEqual(["signed out"]));
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("sets a common status for as long as it usually lasts in two clicks, and clears it the same way", async () => {
    const { user, client } = sidebar({ admin: false });
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({ user: { ...sam, ...body } as User }),
    );
    await accountMenu(user);
    const before = Date.now();
    await user.click(
      screen.getByRole("menuitem", { name: "Set status: In a meeting, for 1 hour" }),
    );
    const ends = updateMe.mock.calls[0]![0].body.statusExpiresAt!;
    expect(updateMe).toHaveBeenCalledWith({
      body: {
        statusEmoji: "💬",
        statusText: "In a meeting",
        statusExpiresAt: expect.any(Number),
      },
    });
    // An hour from the click (UX-61).
    expect(ends - before).toBeGreaterThanOrEqual(3_600_000);
    expect(ends - Date.now()).toBeLessThanOrEqual(3_600_000);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // With a status set, the menu offers to clear it, says until when, and
    // does not offer the one already set.
    act(() =>
      client.store.setState((state) => ({
        self: {
          ...state.self!,
          statusEmoji: "💬",
          statusText: "In a meeting",
          statusExpiresAt: ends,
        },
      })),
    );
    expect(screen.getByRole("button", { name: /, your account$/ })).toHaveTextContent(
      "💬 In a meeting",
    );
    const { items } = await accountMenu(user);
    expect(items.slice(0, 3)).toEqual([
      // What it clears, under its name.
      `Clear status💬 In a meeting · ${statusUntil(ends)}`,
      "🎧Heads downToday",
      "🍜Out for lunch1 hour",
    ]);
    await user.click(
      screen.getByRole("menuitem", {
        name: `Clear status, 💬 In a meeting · ${statusUntil(ends)}`,
      }),
    );
    expect(updateMe).toHaveBeenLastCalledWith({
      body: {
        statusEmoji: "",
        statusText: "",
        statusExpiresAt: null,
      },
    });
  });
});

describe("the workspace switcher", () => {
  const others: OtherWorkspace[] = [
    { url: "https://design.example", name: "Design Guild", handle: "sam" },
    { url: "http://10.0.0.5:8543", name: "Rocket Team", handle: "sam.r" },
  ];

  it("is the workspace's name, and lists the others on this device", async () => {
    const { user } = sidebar({ admin: false, others });
    const trigger = screen.getByRole("button", { name: "Rocket Team, workspace menu" });
    expect(screen.getByRole("heading", { level: 1 })).toContainElement(trigger);
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "Workspace" });
    // A second workspace with this one's name says which account and address it is.
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Invite people",
      "Design Guild · @sam",
      "Rocket Team · @sam.r · 10.0.0.5:8543",
      "Add or join a workspace…",
    ]);
    expect(await accessibilityProblems(menu)).toEqual([]);
  });

  it("marks what waits in the workspaces not open: mentions counted, anything else a nub", () => {
    sidebar({
      admin: false,
      others: [
        { ...others[0]!, waiting: { mentions: 3, unread: true } },
        { ...others[1]!, waiting: { mentions: 0, unread: true } },
      ],
    });
    const rail = screen.getByRole("group", { name: "Workspaces" });
    const design = within(rail).getByRole("button", { name: "Design Guild · @sam, 3 mentions" });
    expect(drawnText(design.querySelector(".badge-mention")!)).toBe("3");
    const quiet = within(rail).getByRole("button", {
      name: "Rocket Team · @sam.r, unread messages",
    });
    const nub = (button: HTMLElement) =>
      button.closest(".group")!.querySelector(".rail-pill")!.getAttribute("data-state");
    expect(nub(design)).toBe("unread");
    expect(nub(quiet)).toBe("unread");
    // The open one keeps its bar.
    expect(nub(within(rail).getByRole("button", { name: "Rocket Team" }))).toBe("current");
  });

  it("folds a category away, keeping the conversation on screen in view", async () => {
    const user = userEvent.setup();
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    const room = (id: string, name: string) => ({
      id,
      type: "public" as const,
      name,
      topic: "",
      description: "",
      creatorId: "U_SAM",
      archived: false,
      createdAt: 0,
    });
    client.store.setState({
      self: sam,
      users: { U_SAM: sam },
      status: "online",
      workspaceName: "Rocket Team",
      channels: { C_A: room("C_A", "alpha"), C_B: room("C_B", "beta") },
      memberships: { C_A: 0, C_B: 0 },
    });
    renderPart(client, <Sidebar />, { channelId: "C_A" });
    const nav = screen.getByRole("navigation");
    const channels = within(nav).getByRole("button", { name: "Channels" });
    expect(channels).toHaveAttribute("aria-expanded", "true");
    expect(within(nav).getByRole("button", { name: /^#\s*beta$/ })).toBeVisible();
    await user.click(channels);
    expect(channels).toHaveAttribute("aria-expanded", "false");
    expect(within(nav).queryByRole("button", { name: /^#\s*beta$/ })).toBeNull();
    expect(within(nav).getByRole("button", { name: /^#\s*alpha$/ })).toBeVisible();
    await user.click(channels);
    expect(within(nav).getByRole("button", { name: /^#\s*beta$/ })).toBeVisible();
  });
});

describe("pausing notifications", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["late in the evening", new Date(2026, 8, 25, 21, 30)],
    ["early in the morning", new Date(2026, 8, 25, 7, 15)],
  ])("pauses until the next morning, %s, rather than for twelve hours", async (_, now) => {
    // Only the clock is fake, so the pointer and the menu still run on real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const { client, user } = sidebar({ admin: false });
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({ user: { ...client.state.self!, ...body } as User }),
    );
    const morning = new Date(2026, 8, 26, 9, 0);
    const time = morning.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

    await user.click(screen.getByRole("button", { name: "Pause notifications" }));
    await user.click(screen.getByRole("menuitem", { name: `Until tomorrow at ${time}` }));

    expect(client.state.self?.dndUntil).toBe(morning.getTime());
    expect(updateMe).toHaveBeenCalledWith({ body: { dndUntil: morning.getTime() } });
    expect(screen.getByText(`Paused until tomorrow at ${time}`)).toBeInTheDocument();
  });
});

describe("a direct message's row", () => {
  it("puts an amber moon on the picture of someone away, and a green dot on someone here (E9)", () => {
    const { client } = sidebar({ admin: false });
    const maya = { ...sam, id: "U_MAYA", handle: "maya", displayName: "Maya Chen" };
    const lee = { ...sam, id: "U_LEE", handle: "lee", displayName: "Lee Park" };
    const dm = (id: string, other: string): Channel => ({
      id,
      type: "dm",
      name: "",
      topic: "",
      description: "",
      creatorId: "U_SAM",
      archived: false,
      createdAt: 0,
      memberIds: ["U_SAM", other],
    });
    act(() =>
      client.store.setState((s) => ({
        users: { ...s.users, U_MAYA: maya, U_LEE: lee },
        channels: { C_MAYA: dm("C_MAYA", "U_MAYA"), C_LEE: dm("C_LEE", "U_LEE") },
        memberships: { C_MAYA: 0, C_LEE: 0 },
        presence: { U_MAYA: "away", U_LEE: "online" },
      })),
    );
    const dot = (id: string) =>
      document.querySelector<HTMLElement>(
        `[data-conversation="${id}"] span.absolute.rounded-full`,
      )!;
    // Away is never green: an amber moon on the sidebar's colour.
    expect(dot("C_MAYA").style.background).toBe("var(--color-deep)");
    const moon = dot("C_MAYA").firstElementChild as HTMLElement;
    expect(moon.style.background).toBe("var(--color-away)");
    expect(moon.style.maskImage).toContain("radial-gradient");
    expect(dot("C_LEE").style.background).toBe("var(--color-online)");
    expect(dot("C_LEE").childElementCount).toBe(0);
  });
});

describe("Activity's count of unread conversations", () => {
  it("counts what waits as the window's title does: muted, archived and closed conversations aside", async () => {
    const { client } = sidebar({ admin: false });
    const room = (id: string, extra: Partial<Channel> = {}): Channel => ({
      id,
      type: "public",
      name: id.toLowerCase(),
      topic: "",
      description: "",
      creatorId: "U_SAM",
      archived: false,
      createdAt: 0,
      ...extra,
    });
    act(() =>
      client.store.setState({
        channels: {
          C_PLAN: room("C_PLAN"),
          C_QUIET: room("C_QUIET"),
          C_OLD: room("C_OLD", { archived: true }),
          C_SHUT: room("C_SHUT", { type: "dm", name: "", memberIds: ["U_SAM", "U_LEE"] }),
        },
        memberships: { C_PLAN: 1, C_QUIET: 1, C_OLD: 1, C_SHUT: 1 },
        channelLastSeq: { C_PLAN: 2, C_QUIET: 2, C_OLD: 2, C_SHUT: 2 },
        prefs: { C_QUIET: { muted: true }, C_SHUT: { hiddenSeq: 2 } } as never,
      }),
    );
    expect(drawnText(await screen.findByRole("img", { name: "Unread conversations" }))).toBe("1");
  });
});
