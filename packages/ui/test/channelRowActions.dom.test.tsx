import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { Sidebar } from "../src/components/Sidebar.js";
import { renderPart } from "./workspaceParts.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Discord's two buttons at the end of a channel's row: invite, and the
 * channel's settings, then More, with Star and Mute (UX-20). Inviting to a
 * public channel is inviting to the workspace, since everyone in it is in
 * every public channel; a private one is joined by being added, from its
 * Members tab.
 */
const person = (role: User["role"], canInvite?: boolean): User => ({
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
  canInvite: canInvite ?? true,
});
const channel = (id: string, name: string, type: Channel["type"] = "public"): Channel => ({
  id,
  type,
  name,
  topic: "",
  description: "",
  creatorId: "U_OWNER",
  archived: false,
  createdAt: 0,
});
const general = channel("C_GENERAL", "general");
const leads = channel("C_LEADS", "leads", "private");
const dm = { ...channel("C_DM", "", "dm"), memberIds: ["U_SAM", "U_MAYA"] };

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

function sidebar(self: User) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self,
    users: { [self.id]: self, U_MAYA: { ...person("member"), id: "U_MAYA", displayName: "Maya" } },
    channels: { [general.id]: general, [leads.id]: leads, [dm.id]: dm },
    memberships: { [general.id]: 0, [leads.id]: 0, [dm.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
  });
  const onInvite = vi.fn();
  const onChannelDetails = vi.fn();
  const { navigation } = renderPart(client, <Sidebar />, { channelId: general.id });
  // Where each button went, as the screen would open it.
  navigation.store.subscribe((s, was) => {
    if (s.dialog === was.dialog) return;
    if (s.dialog.kind === "invite") onInvite();
    if (s.dialog.kind === "channel-details")
      onChannelDetails(...(s.dialog.tab ? [s.channelId, s.dialog.tab] : [s.channelId]));
  });
  /** The buttons in the row of the channel or conversation named. */
  const row = (name: RegExp) =>
    within(screen.getByRole("button", { name }).closest("li")!)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent);
  return { client, onInvite, onChannelDetails, row, user: userEvent.setup() };
}

describe("a channel's row in the sidebar", () => {
  it("ends with invite, settings and More, which do what they say", async () => {
    const { onInvite, onChannelDetails, row, user } = sidebar(person("member"));
    expect(row(/^#\s*general$/).slice(1)).toEqual([
      "Invite people",
      "Channel settings for general",
      "More options for general",
    ]);
    expect(row(/^Private channel\s*leads$/).slice(1)).toEqual([
      "Add people to leads",
      "Channel settings for leads",
      "More options for leads",
    ]);
    // A direct message has neither invite nor settings, only More.
    const dmRow = [...document.querySelectorAll<HTMLElement>("li.channel-item")].at(-1)!;
    expect(
      within(dmRow)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label"))
        .slice(1),
    ).toEqual(["More options for Maya"]);

    await user.click(screen.getByRole("button", { name: "Invite people" }));
    expect(onInvite).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "Channel settings for general" }));
    expect(onChannelDetails).toHaveBeenLastCalledWith(general.id);
    await user.click(screen.getByRole("button", { name: "Add people to leads" }));
    expect(onChannelDetails).toHaveBeenLastCalledWith(leads.id, "members");
  });

  it("offers inviting only to someone who may invite", () => {
    const { row } = sidebar(person("member", false));
    expect(row(/^#\s*general$/).slice(1)).toEqual([
      "Channel settings for general",
      "More options for general",
    ]);
    // Adding to a private channel is the channel's to allow, not the workspace's.
    expect(row(/^Private channel\s*leads$/).slice(1)).toEqual([
      "Add people to leads",
      "Channel settings for leads",
      "More options for leads",
    ]);
  });
});

describe("closing a direct conversation", () => {
  const prefs = (hiddenSeq: number | null) => ({
    notifyLevel: "all" as const,
    notifyChosen: true,
    muted: false,
    starred: false,
    sectionId: null,
    hiddenSeq,
  });
  const dmRow = () => screen.queryByRole("button", { name: /^Maya$/ });

  it("takes it out of the sidebar until someone writes, with Undo", async () => {
    const { client, user } = sidebar(person("member"));
    const save = vi.spyOn(client.preferences, "setChannelPrefs");
    // The workspace takes each change as sent.
    spyOnEndpoint(client.api, endpoints.setChannelPrefs).mockImplementation(
      async ({ params: { id }, body: patch }) => ({
        prefs: { ...client.state.prefs[id]!, ...patch } as never,
      }),
    );
    act(() => client.store.setState({ prefs: { C_DM: prefs(null) }, channelLastSeq: { C_DM: 9 } }));
    await user.click(screen.getByRole("button", { name: "More options for Maya" }));
    await user.click(screen.getByRole("menuitem", { name: "Close conversation" }));
    expect(save).toHaveBeenCalledWith("C_DM", { hiddenSeq: 9 });
    expect(dmRow()).toBeNull();
    expect(
      await screen.findByText(
        "Closed your conversation with Maya. It comes back when someone writes.",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(save).toHaveBeenLastCalledWith("C_DM", { hiddenSeq: null });
    expect(dmRow()).not.toBeNull();
  });
});

describe("holding a row on a touchscreen", () => {
  const touchscreen = () =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("hover: none"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

  it("opens its menu, as iOS gives no right-click, and does not open the channel too", () => {
    vi.useFakeTimers();
    try {
      touchscreen();
      sidebar(person("member"));
      const row = screen.getByRole("button", { name: /^#\s*general$/ });
      // A drag would start from the hold on iOS, and take it.
      expect(row).not.toHaveAttribute("draggable");
      fireEvent.touchStart(row, { touches: [{ clientX: 10, clientY: 10 }] });
      act(() => void vi.advanceTimersByTime(500));
      fireEvent.touchEnd(row);
      expect(screen.getByRole("menu", { name: "Options for general" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * The rows React drew again since `before`: a component drawn anew gets a new
 * first hook, so a row whose first hook is still one of `before`'s was not.
 */
function rowsDrawn(before?: Set<unknown>): { hooks: Set<unknown>; drawn: number } {
  const container = document.body.firstElementChild!;
  const key = Object.keys(container).find((k) => k.startsWith("__reactContainer$"))!;
  type Fiber = {
    type: unknown;
    child: Fiber | null;
    sibling: Fiber | null;
    memoizedState: unknown;
  };
  const host = (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key]!;
  const hooks = new Set<unknown>();
  let drawn = 0;
  const stack = [host.stateNode.current];
  while (stack.length) {
    const fiber = stack.pop()!;
    if (typeof fiber.type === "function" && fiber.type.name === "ChannelRow") {
      hooks.add(fiber.memoizedState);
      if (before && !before.has(fiber.memoizedState)) drawn++;
    }
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  return { hooks, drawn };
}

describe("the sidebar's rows", () => {
  // O21: each of these redrew every row, with its hints and menu.
  it("are drawn again only where what they show changed", async () => {
    const { client } = sidebar(person("member"));
    const s = () => client.store.getState();
    const drawnBy = async (change: () => void) => {
      const { hooks } = rowsDrawn();
      // Unread is heard a moment after the change (useSettledWorkspace).
      await act(async () => change());
      return rowsDrawn(hooks).drawn;
    };
    // A message elsewhere marks that row unread; the next one there changes nothing shown.
    expect(await drawnBy(() => client.store.setState({ channelLastSeq: { [leads.id]: 1 } }))).toBe(
      1,
    );
    expect(await drawnBy(() => client.store.setState({ channelLastSeq: { [leads.id]: 2 } }))).toBe(
      0,
    );
    // Maya coming online changes her face's dot, not the row around it.
    expect(await drawnBy(() => client.store.setState({ presence: { U_MAYA: "online" } }))).toBe(0);
    expect(
      document.querySelector(`[data-conversation="${dm.id}"] [data-presence]`),
    ).toHaveAttribute("data-presence", "active");
    // A draft saved again as its writer types.
    act(() => client.store.setState({ drafts: { [general.id]: "Half" } }));
    expect(
      await drawnBy(() =>
        client.store.setState({ drafts: { ...s().drafts, [general.id]: "Half a" } }),
      ),
    ).toBe(0);
  });
});
