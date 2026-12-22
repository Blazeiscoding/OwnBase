import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { webPlatform, type Platform, type ShareableSource } from "../src/platform.js";
import { HuddleControls } from "../src/components/HuddleControls.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * The desktop app's own screen picker, in the manner of Discord's (CALL-01):
 * windows and screens with a picture of each, how sharp and smooth to send
 * it, and Share. A browser keeps its own picker.
 */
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

const shot = (id: string) => `data:image/jpeg;base64,${id}`;
const editor: ShareableSource = {
  id: "window:1:0",
  name: "Editor",
  kind: "window",
  thumbnail: shot("editor"),
  icon: "data:image/png;base64,editor",
};
const notes: ShareableSource = {
  id: "window:2:0",
  name: "Notes",
  kind: "window",
  thumbnail: "",
  icon: "",
};
const screen1: ShareableSource = {
  id: "screen:0:0",
  name: "Screen 1",
  kind: "screen",
  thumbnail: shot("one"),
  icon: "",
};
const screen2: ShareableSource = { ...screen1, id: "screen:1:0", name: "Screen 2" };

function picker(
  options: {
    /** A fresh list, with pictures taken now. */
    sources?: () => Promise<ShareableSource[]>;
    /** The last list, given at once; none unless given. */
    quick?: () => Promise<ShareableSource[] | null>;
    choose?: (id: string) => Promise<void>;
    desktop?: boolean;
    /** This computer can share a screen's sound. */
    sound?: boolean;
  } = {},
) {
  const full = options.sources ?? (async () => [screen1, screen2, editor, notes]);
  const sources = vi.fn((asked?: { quick?: boolean }) =>
    asked?.quick ? (options.quick?.() ?? Promise.resolve(null)) : full(),
  );
  const choose = vi.fn(options.choose ?? (async () => {}));
  const platform: Platform = {
    ...webPlatform(),
    ...(options.desktop === false
      ? {}
      : { screenShare: { sources, choose, sound: options.sound ?? false } }),
  };
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { U_SAM: sam },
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
      peers: [],
    },
  });
  const share = vi.spyOn(client.calls, "toggleScreenShare").mockResolvedValue();
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <HuddleControls onOpenSettings={() => {}} />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { platform, client, sources, choose, share };
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Share screen" }));
  return screen.findByRole("dialog", { name: "Share your screen" });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

describe("in a browser", () => {
  it("asks the browser, which shows its own picker", async () => {
    const user = userEvent.setup();
    const { share } = picker({ desktop: false });
    await user.click(screen.getByRole("button", { name: "Share screen" }));
    // At the quality kept on this device, or the default where none is.
    expect(share).toHaveBeenCalledWith({
      height: expect.any(Number),
      frameRate: expect.any(Number),
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("choosing what to share in the desktop app", () => {
  it("opens the app's own picker, with windows first and a picture of each", async () => {
    const user = userEvent.setup();
    const { share } = picker();
    const dialog = await open(user);
    expect(share).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("tab", { name: "Windows" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const windows = await within(dialog).findByRole("radiogroup", { name: "Windows" });
    expect(
      within(windows)
        .getAllByRole("radio")
        .map((r) => r.closest("label")!.textContent),
    ).toEqual(["Editor", "Notes"]);
    expect(windows.querySelector(`img[src="${shot("editor")}"]`)).not.toBeNull();
    // No window is chosen for you: the one on top is usually this app.
    expect(within(windows).getByRole("radio", { name: "Editor" })).not.toBeChecked();
    expect(within(dialog).getByRole("button", { name: "Share window" })).toBeEnabled();
  });

  it("says to choose a window when Share is pressed without one, and goes to the list", async () => {
    const user = userEvent.setup();
    const { choose, share } = picker();
    const dialog = await open(user);
    const windows = await within(dialog).findByRole("radiogroup", { name: "Windows" });
    const button = within(dialog).getByRole("button", { name: "Share window" });
    expect(button).not.toHaveAttribute("aria-disabled");

    await user.click(button);
    expect(choose).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose a window to share.");
    expect(windows).toHaveAttribute("aria-invalid", "true");
    expect(windows).toHaveAccessibleDescription("Choose a window to share.");
    // Focus is on the first window, which is not chosen by being focused.
    const editor = within(windows).getByRole("radio", { name: "Editor" });
    expect(editor).toHaveFocus();
    expect(editor).not.toBeChecked();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    // Enter in the list asks the same; choosing one takes the complaint away.
    await user.keyboard("{Enter}");
    expect(choose).not.toHaveBeenCalled();
    await user.keyboard("{ArrowRight}");
    expect(within(windows).getByRole("radio", { name: "Notes" })).toBeChecked();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(windows).not.toHaveAttribute("aria-invalid");
    await user.click(button);
    expect(choose).toHaveBeenCalledWith("window:2:0", { sound: false });
  });

  it("shares the window chosen, at the quality chosen, and closes", async () => {
    const user = userEvent.setup();
    const { choose, share } = picker();
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("radio", { name: "Editor" }));
    await user.click(within(dialog).getByRole("radio", { name: "720p" }));
    await user.click(within(dialog).getByRole("radio", { name: "30 fps" }));
    await user.click(within(dialog).getByRole("button", { name: "Share window" }));
    expect(choose).toHaveBeenCalledWith("window:1:0", { sound: false });
    expect(share).toHaveBeenCalledWith({ height: 720, frameRate: 30 }, false);
    // Named to the main process before the huddle asks for a screen.
    expect(choose.mock.invocationCallOrder[0]).toBeLessThan(share.mock.invocationCallOrder[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("sharing the screen's sound", () => {
  it("is offered where this computer can share it, on to begin with, and sent", async () => {
    const user = userEvent.setup();
    const { choose, share } = picker({ sound: true });
    const dialog = await open(user);
    const sound = within(dialog).getByRole("switch", { name: "Share sound" });
    expect(sound).toBeChecked();
    expect(dialog).toHaveAccessibleDescription(
      "Everyone in the huddle sees what you share and hears your computer's sound.",
    );
    await within(dialog).findByRole("radio", { name: "Editor" });
    expect(await accessibilityProblems(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole("tab", { name: "Screens" }));
    await user.click(within(dialog).getByRole("button", { name: "Share screen" }));
    expect(choose).toHaveBeenCalledWith("screen:0:0", { sound: true });
    expect(share).toHaveBeenCalledWith({ height: 1080, frameRate: 15 }, true);
  });

  it("is not offered where this computer cannot share it", async () => {
    const user = userEvent.setup();
    const { choose, share } = picker();
    const dialog = await open(user);
    expect(within(dialog).queryByRole("switch")).toBeNull();
    await user.click(within(dialog).getByRole("tab", { name: "Screens" }));
    await user.click(within(dialog).getByRole("button", { name: "Share screen" }));
    expect(choose).toHaveBeenCalledWith("screen:0:0", { sound: false });
    expect(share).toHaveBeenCalledWith({ height: 1080, frameRate: 15 }, false);
  });
});

describe("when sharing does not go as chosen", () => {
  it("says a window has closed since it was listed, and keeps the picker open", async () => {
    const user = userEvent.setup();
    const { share } = picker({
      choose: () => Promise.reject(new Error("That window has closed. Choose another.")),
    });
    const dialog = await open(user);
    await user.click(await within(dialog).findByRole("radio", { name: "Editor" }));
    await user.click(within(dialog).getByRole("button", { name: "Share window" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "That window has closed. Choose another.",
    );
    expect(share).not.toHaveBeenCalled();
    // Said beside the list, with focus back on the choice it is about.
    const windows = within(dialog).getByRole("radiogroup", { name: "Windows" });
    expect(windows).toHaveAccessibleDescription("That window has closed. Choose another.");
    expect(within(windows).getByRole("radio", { name: "Editor" })).toHaveFocus();
    // Choosing again clears it.
    await user.click(within(dialog).getByRole("radio", { name: "Notes" }));
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });
});

describe("keeping the pictures fresh", () => {
  it("shows the last list at once, while fresh pictures are taken", async () => {
    const user = userEvent.setup();
    let fresh!: (sources: ShareableSource[]) => void;
    picker({
      quick: async () => [screen1, { ...editor, name: "Editor (last time)" }],
      sources: () => new Promise((resolve) => (fresh = resolve)),
    });
    const dialog = await open(user);
    expect(await within(dialog).findByRole("radio", { name: "Editor (last time)" })).toBeVisible();
    await act(async () => fresh([screen1, editor, notes]));
    expect(await within(dialog).findByRole("radio", { name: "Notes" })).toBeVisible();
    expect(within(dialog).getByRole("radio", { name: "Editor" })).toBeVisible();
  });
});
