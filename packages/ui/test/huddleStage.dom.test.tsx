import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type HuddlePeer, type HuddleState } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ToastProvider } from "../src/components/Toast.js";
import { webPlatform, type Platform } from "../src/platform.js";
import { HuddleBar, HuddleButton } from "../src/components/HuddleBar.js";
import { bestFit, HuddleStage, stripSize } from "../src/components/HuddleStage.js";
import { useHuddleView } from "../src/lib/huddleView.js";
import { accessibilityProblems } from "./accessibility.js";

// Every tile without a camera draws its person's avatar once a render, so
// counting avatars by person counts tile renders. It draws the real one.
const drawn = vi.hoisted(() => new Map<string, number>());
vi.mock("../src/components/Avatar.js", async (load) => {
  const real = await load<typeof import("../src/components/Avatar.js")>();
  return {
    ...real,
    Avatar: (props: Parameters<typeof real.Avatar>[0]) => {
      const id = props.user?.id ?? "";
      drawn.set(id, (drawn.get(id) ?? 0) + 1);
      return real.Avatar(props);
    },
  };
});

/** Where call preferences are kept, as in the app. */
const platform = webPlatform();

// jsdom has no media pipeline: a video only needs somewhere to put a stream.
beforeAll(() => {
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});
// A stream with no video tracks: jsdom has no MediaStream.
const stream = () => ({ getVideoTracks: () => [] }) as unknown as MediaStream;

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

const peer = (userId: string, media: Partial<HuddlePeer> = {}): HuddlePeer => ({
  userId,
  audioStream: null,
  cameraStream: null,
  screenStream: null,
  connected: true,
  micMuted: false,
  speaking: false,
  ...media,
});

/** A huddle in #general over a client that never connects, you being Sam. */
function huddleClient(huddle: Partial<HuddleState>) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const sam = person("U_SAM", "Sam Rivera");
  client.store.setState({
    self: sam,
    users: { U_SAM: sam, U_PRIYA: person("U_PRIYA", "Priya Shah") },
    channels: { C_GENERAL: general },
    status: "online",
    huddle: {
      channelId: "C_GENERAL",
      micMuted: false,
      cameraOn: false,
      sharingScreen: false,
      localCameraStream: null,
      localScreenStream: null,
      speaking: false,
      micLost: false,
      peers: [peer("U_PRIYA")],
      ...huddle,
    },
  });
  return client;
}

function stage(
  huddle: Partial<HuddleState>,
  { on = platform, chat }: { on?: Platform; chat?: { shown: boolean } } = {},
) {
  const client = huddleClient(huddle);
  const onHide = vi.fn();
  const onToggle = vi.fn();
  render(
    <PlatformContext.Provider value={on}>
      <ClientContext.Provider value={client}>
        <HuddleStage
          onOpenSettings={() => {}}
          onHide={onHide}
          chat={chat && { shown: chat.shown, onToggle }}
        />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { client, onHide, onToggle, user: userEvent.setup() };
}

const region = () => screen.getByRole("region", { name: "Huddle call" });
const control = (name: string) => within(region()).getByRole("button", { name });

/** Full screen as a browser gives it, which jsdom has none of. */
function fakeFullscreen() {
  let element: Element | null = null;
  const change = () => document.dispatchEvent(new Event("fullscreenchange"));
  const enter = vi.fn(function (this: Element) {
    element = this;
    change();
    return Promise.resolve();
  });
  const exit = vi.fn(() => {
    element = null;
    change();
    return Promise.resolve();
  });
  Object.defineProperty(document, "fullscreenEnabled", { configurable: true, get: () => true });
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => element });
  Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
    configurable: true,
    value: enter,
  });
  Object.defineProperty(document, "exitFullscreen", { configurable: true, value: exit });
  const restore = () => {
    for (const name of ["fullscreenEnabled", "fullscreenElement", "exitFullscreen"])
      Reflect.deleteProperty(document, name);
    Reflect.deleteProperty(HTMLElement.prototype, "requestFullscreen");
  };
  return { enter, exit, restore };
}

describe("the call", () => {
  it("shows everyone as a tile in a call without video, as Discord shows a voice channel", async () => {
    stage({ peers: [peer("U_PRIYA", { micMuted: true })] });
    expect(region()).toHaveTextContent("#general");
    const everyone = within(region()).getByRole("list", { name: "Everyone in the huddle" });
    expect(
      within(everyone)
        .getAllByRole("group")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["You, camera off", "Priya Shah, camera off, muted"]);
    // The controls are the call's own, along its bottom.
    expect(within(region()).getByRole("group", { name: "Huddle controls" })).toBeVisible();
    expect(control("Leave")).toBeVisible();
    expect(await accessibilityProblems(region())).toEqual([]);
  });

  it("draws again only the tile of whoever started or stopped talking", () => {
    const ids = ["U_A", "U_B", "U_C", "U_D", "U_E"];
    const { client } = stage({ peers: ids.map((id) => peer(id)) });
    act(() =>
      client.store.setState((s) => ({
        users: { ...s.users, ...Object.fromEntries(ids.map((id) => [id, person(id, id)])) },
      })),
    );
    drawn.clear();
    act(() => {
      const huddle = client.store.getState().huddle!;
      client.store.setState({
        huddle: {
          ...huddle,
          peers: huddle.peers.map((p) => (p.userId === "U_C" ? { ...p, speaking: true } : p)),
        },
      });
    });
    expect([...drawn.keys()]).toEqual(["U_C"]);
  });

  it("gives everyone a tile of the same size, and says whose camera or microphone is off", async () => {
    stage({
      localCameraStream: stream(),
      cameraOn: true,
      peers: [peer("U_PRIYA", { micMuted: true })],
    });
    const everyone = within(region()).getByRole("list", { name: "Everyone in the huddle" });
    expect(
      within(everyone)
        .getAllByRole("group")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["You", "Priya Shah, camera off, muted"]);
    expect(await accessibilityProblems(region())).toEqual([]);
  });

  it("says who is deafened on their tile, in place of muted (K16)", async () => {
    stage({
      deafened: true,
      micMuted: true,
      peers: [peer("U_PRIYA", { micMuted: true, deafened: true })],
    });
    const everyone = within(region()).getByRole("list", { name: "Everyone in the huddle" });
    expect(
      within(everyone)
        .getAllByRole("group")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["You, camera off, deafened", "Priya Shah, camera off, deafened"]);
    expect(control("Deafen")).toHaveAttribute("aria-pressed", "true");
    expect(await accessibilityProblems(region())).toEqual([]);
  });

  it("sets how loud someone is to you from their tile, in the tile so it shows in full screen", async () => {
    // A device of its own, so nobody stays muted for the tests after.
    const device = {
      kind: "web",
      storage: { get: async () => null, set: async () => {} },
      notify: () => {},
    } as unknown as Platform;
    const { user } = stage({ localCameraStream: stream(), cameraOn: true }, { on: device });
    const everyone = within(region()).getByRole("list", { name: "Everyone in the huddle" });
    // Yours is not yours to set.
    expect(within(everyone).getAllByRole("button", { name: /^Volume for / })).toHaveLength(1);
    const open = within(everyone).getByRole("button", { name: "Volume for Priya Shah" });
    expect(open).toHaveAttribute("aria-expanded", "false");
    await user.click(open);
    expect(open).toHaveAttribute("aria-expanded", "true");
    const tile = within(everyone).getByRole("group", { name: "Priya Shah, camera off" });
    // Inside her tile, not portalled out of the call.
    const volume = within(tile).getByRole("slider", { name: "Priya Shah's volume" });
    expect(volume).toHaveValue("100");
    await user.click(within(tile).getByRole("button", { name: "Mute Priya Shah for you" }));
    expect(
      within(everyone).getByRole("group", { name: "Priya Shah, camera off, muted for you" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(within(everyone).queryByRole("slider")).not.toBeInTheDocument();
    expect(open).toHaveFocus();
    expect(await accessibilityProblems(region())).toEqual([]);
  });

  it("says a shared screen has sound, and sets its volume apart from the sharer's voice", async () => {
    const device = {
      kind: "web",
      storage: { get: async () => null, set: async () => {} },
      notify: () => {},
    } as unknown as Platform;
    const { user } = stage(
      { peers: [peer("U_PRIYA", { screenStream: stream(), screenSoundStream: stream() })] },
      { on: device },
    );
    const share = within(region()).getByRole("group", { name: "Priya Shah's screen, with sound" });
    await user.click(control("Volume for Priya Shah's screen"));
    expect(within(share).getByRole("slider", { name: "Priya Shah's screen volume" })).toHaveValue(
      "100",
    );
    await user.click(
      within(share).getByRole("button", { name: "Mute Priya Shah's screen for you" }),
    );
    expect(
      within(region()).getByRole("group", { name: "Priya Shah's screen, sound muted for you" }),
    ).toBeInTheDocument();
    // Her voice is as it was.
    const strip = within(region()).getByRole("list", { name: "Everyone else" });
    expect(within(strip).getByRole("button", { name: "Pin Priya Shah, camera off" })).toBeVisible();
    expect(await accessibilityProblems(region())).toEqual([]);
  });

  it("gives a shared screen the main view, and lets you pin someone in its place", async () => {
    const { user } = stage({
      peers: [peer("U_PRIYA", { cameraStream: stream(), screenStream: stream() })],
    });
    expect(region()).toHaveTextContent("Priya Shah is sharing their screen");
    const strip = () => within(region()).getByRole("list", { name: "Everyone else" });
    expect(within(region()).getByRole("group", { name: "Priya Shah's screen" })).toBeVisible();
    expect(
      within(strip())
        .getAllByRole("button")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["Pin You, camera off", "Pin Priya Shah"]);
    expect(await accessibilityProblems(region())).toEqual([]);

    await user.click(within(strip()).getByRole("button", { name: "Pin Priya Shah" }));
    expect(region()).toHaveTextContent("Priya Shah is pinned");
    expect(within(strip()).getByRole("button", { name: "Pin Priya Shah's screen" })).toBeVisible();

    await user.click(control("Unpin Priya Shah"));
    expect(region()).toHaveTextContent("Priya Shah is sharing their screen");
  });

  it("fills the screen with a share, everyone else put away at first, until Escape", async () => {
    const fullscreen = fakeFullscreen();
    try {
      const { user } = stage({
        peers: [peer("U_PRIYA", { cameraStream: stream(), screenStream: stream() })],
      });
      const strip = () => within(region()).queryByRole("list", { name: "Everyone else" });
      await user.click(control("Full screen"));
      expect(fullscreen.enter).toHaveBeenCalledOnce();
      expect(fullscreen.enter.mock.contexts[0]).toBe(region());
      expect(control("Full screen")).toHaveAttribute("aria-pressed", "true");
      // The share alone: nobody else, and nothing that only matters beside the chat.
      expect(strip()).toBeNull();
      expect(control("Everyone else")).toHaveAttribute("aria-pressed", "false");
      expect(within(region()).queryByRole("button", { name: "Hide call" })).toBeNull();
      // Menus would open outside the full-screen picture, out of sight.
      expect(within(region()).queryByRole("button", { name: "Microphone and speaker" })).toBeNull();
      await user.click(control("Everyone else"));
      expect(strip()).toBeVisible();

      // The desktop app does not leave full screen on Escape by itself.
      await user.keyboard("{Escape}");
      expect(fullscreen.exit).toHaveBeenCalledOnce();
      expect(control("Full screen")).toHaveAttribute("aria-pressed", "false");
      // Out of full screen, the row is as it was there.
      expect(strip()).toBeVisible();
    } finally {
      fullscreen.restore();
    }
  });

  it("tells the client how big it draws everyone's camera and share, and nothing out of sight (E13b)", async () => {
    // jsdom lays nothing out, so the stage is given a size to fit tiles to.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1000, height: 600 }),
    );
    const visibility = vi.spyOn(document, "visibilityState", "get");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 2 });
    try {
      const { client } = stage({ peers: [peer("U_PRIYA", { cameraStream: stream() })] });
      const told = vi.spyOn(client.calls, "setCallViews");
      await act(async () => {});
      // You and Priya, one above the other; her tile in device pixels, at twice the CSS.
      const tile = Math.floor(bestFit(2, 1000, 600).width / (16 / 9));
      expect(told).toHaveBeenCalledOnce();
      expect(told).toHaveBeenLastCalledWith(
        new Map([["U_PRIYA", { camera: tile * 2, screen: 0 }]]),
      );

      visibility.mockReturnValue("hidden");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(told).toHaveBeenLastCalledWith(new Map());
      visibility.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      expect(told.mock.lastCall![0].get("U_PRIYA")).toEqual({ camera: tile * 2, screen: 0 });

      cleanup();
      expect(told).toHaveBeenLastCalledWith(new Map());

      // A share large, her camera in the row under it, then that row put away.
      const shared = stage({
        peers: [peer("U_PRIYA", { cameraStream: stream(), screenStream: stream() })],
      });
      const toldShare = vi.spyOn(shared.client.calls, "setCallViews");
      await act(async () => {});
      const withRow = toldShare.mock.lastCall![0].get("U_PRIYA")!;
      expect(withRow.camera).toBeGreaterThan(0);
      expect(withRow.screen).toBeGreaterThan(withRow.camera * 3);
      await shared.user.click(control("Everyone else"));
      await act(async () => {});
      const rowAway = toldShare.mock.lastCall![0].get("U_PRIYA")!;
      expect(rowAway.camera).toBe(0);
      expect(rowAway.screen).toBeGreaterThan(withRow.screen);
    } finally {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
      vi.restoreAllMocks();
    }
  });

  it("has nothing that moves forever, or blurs a video, so a still call is not drawn again (E13b)", () => {
    // Either has every frame of the call drawn again: in a call of seven each
    // cost a fifth of a core per person. The spinner shows only while connecting.
    const busy = (root: Element) =>
      [...root.querySelectorAll("[class]")]
        .map((el) => el.getAttribute("class")!)
        .filter((names) => /(^|\s)(backdrop-blur\S*|animate-(?!spin)\S+)/.test(names));
    // Everyone the same size, with a pin and a volume over each tile, then a share large.
    stage({ peers: [peer("U_PRIYA", { cameraStream: stream() })] });
    expect(within(region()).getAllByRole("button", { name: /^Pin / }).length).toBeGreaterThan(0);
    expect(busy(region())).toEqual([]);
    cleanup();
    const { client } = stage({
      peers: [peer("U_PRIYA", { cameraStream: stream(), screenStream: stream() })],
    });
    expect(busy(region())).toEqual([]);
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <HuddleButton channelId="C_GENERAL" />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const pill = screen.getByText("In huddle").parentElement!;
    expect(busy(pill)).toEqual([]);
  });
});

describe("the huddle bar", () => {
  function bar(huddle: Partial<HuddleState>, view?: "call" | "chat") {
    const client = huddleClient(huddle);
    const onViewChange = vi.fn();
    const ui = (next?: "call" | "chat") => (
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <HuddleBar onOpenSettings={() => {}} view={next} onViewChange={onViewChange} />
        </ClientContext.Provider>
      </PlatformContext.Provider>
    );
    const { rerender } = render(ui(view));
    return { onViewChange, rerender: (next: "call" | "chat") => rerender(ui(next)) };
  }

  it("says reconnecting for someone whose connection dropped, connecting for someone arriving", () => {
    bar({ peers: [peer("U_PRIYA", { connected: false, reconnecting: true })] });
    expect(screen.getByRole("status")).toHaveTextContent("With Priya Shah · Reconnecting…");
    cleanup();
    bar({ peers: [peer("U_PRIYA", { connected: false })] });
    expect(screen.getByRole("status")).toHaveTextContent("With Priya Shah · Connecting…");
  });

  it("says once, in a notice that goes by itself, when a call grows past what it holds (E13b)", () => {
    const onCamera = (n: number) =>
      Array.from({ length: n }, (_, i) => peer(`U_${i}`, { cameraStream: stream() }));
    const client = huddleClient({ peers: onCamera(8) });
    vi.useFakeTimers();
    try {
      render(
        <ToastProvider>
          <PlatformContext.Provider value={platform}>
            <ClientContext.Provider value={client}>
              <HuddleBar onOpenSettings={() => {}} />
            </ClientContext.Provider>
          </PlatformContext.Provider>
        </ToastProvider>,
      );
      const huddle = () => client.store.getState().huddle!;
      // Eight cameras hold up, and the bar itself no longer says anything about size.
      expect(screen.queryByText(/can stutter/)).toBeNull();
      expect(screen.getAllByRole("status")).toHaveLength(1);

      // Yours makes nine: told once, politely, with nothing to press but Dismiss.
      act(() => client.store.setState({ huddle: { ...huddle(), cameraOn: true } }));
      const notice = screen.getByText(
        "With more than 8 cameras on, the call can stutter. Turning cameras off helps.",
      );
      expect(notice.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
      // Someone else joining while it stays that big says nothing new: the notice
      // goes when its own five seconds are up, not five seconds after the join.
      act(() => void vi.advanceTimersByTime(4000));
      act(() =>
        client.store.setState({ huddle: { ...huddle(), peers: [...huddle().peers, peer("U_X")] } }),
      );
      act(() => void vi.advanceTimersByTime(1500));
      expect(screen.queryByText(/can stutter/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("which view a huddle opens in", () => {
  function View() {
    const [view, setView] = useHuddleView();
    return (
      <>
        <output aria-label="View">{view}</output>
        <button onClick={() => setView("call")}>Show call</button>
        <button onClick={() => setView("chat")}>Hide call</button>
      </>
    );
  }
  function watch(huddle: Partial<HuddleState>) {
    const client = huddleClient(huddle);
    render(
      <ClientContext.Provider value={client}>
        <View />
      </ClientContext.Provider>,
    );
    const set = (next: Partial<HuddleState>) =>
      act(() => client.store.setState((s) => ({ huddle: { ...s.huddle!, ...next } })));
    return { client, set, user: userEvent.setup() };
  }
  const view = () => screen.getByRole("status", { name: "View" }).textContent;

  it("opens the call when video starts, and goes back to the chat when it stops", () => {
    const { set } = watch({});
    expect(view()).toBe("chat");
    set({ localCameraStream: stream(), cameraOn: true });
    expect(view()).toBe("call");
    set({ localCameraStream: null, cameraOn: false });
    expect(view()).toBe("chat");
  });
});

describe("fitting tiles to the call", () => {
  it("never lets the tiles spill out of the call", () => {
    for (const [count, width, height] of [
      [3, 1000, 600],
      [4, 1600, 400],
      [5, 390, 300],
      [7, 1280, 720],
      [8, 700, 900],
    ] as const) {
      const fit = bestFit(count, width, height);
      const rows = Math.ceil(count / fit.columns);
      expect(fit.columns * fit.width + (fit.columns - 1) * 12).toBeLessThanOrEqual(width);
      expect(rows * (fit.width / (16 / 9)) + (rows - 1) * 12).toBeLessThanOrEqual(height);
      expect(fit.width).toBeGreaterThan(0);
    }
  });
});

describe("the row under the main view", () => {
  it("narrows the thumbnails so six people fit across, rather than cutting the last one off", () => {
    // The user's call: six others under a share, about 1150 px across.
    const row = stripSize(6, 1150, 700);
    expect(row.height).toBeLessThan(119);
    expect(row.scrolls).toBe(false);
    expect(6 * row.width + 5 * 8).toBeLessThanOrEqual(1150);
    expect(row.width / row.height).toBeCloseTo(16 / 9, 1);
  });
});
