import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { AccountDialog } from "../src/components/AccountDialog.js";
import { paletteCommands, useActionContext } from "../src/lib/actions.js";
import { renderPart } from "./workspaceParts.js";
import { FIRST_PAINT_KEY, useApplyAppearance } from "../src/lib/appearance.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { endpoints } from "@ownbase/protocol";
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.density;
  delete document.documentElement.dataset.textSize;
  localStorage.removeItem(FIRST_PAINT_KEY);
  for (const bar of document.head.querySelectorAll('meta[name="theme-color"]')) bar.remove();
});

function Applied() {
  useApplyAppearance();
  return null;
}

/**
 * Appearance settings on a device whose storage holds `saved`, and may refuse
 * to save. With `held`, the storage answers only once `read` is called.
 */
function appearance(
  saved: unknown,
  options: { failSave?: boolean; held?: boolean; setWindowTheme?: Platform["setWindowTheme"] } = {},
) {
  const set = vi.fn(async (_name: string, _value: unknown) => {
    if (options.failSave) throw new Error("storage is full");
  });
  let read = () => {};
  const answered = options.held ? new Promise<void>((resolve) => (read = resolve)) : null;
  const platform: Platform = {
    kind: "web",
    storage: {
      get: async <T,>(name: string) => {
        await answered;
        return (name === "appearance" ? saved : null) as T | null;
      },
      set,
    },
    notify: () => {},
    ...(options.setWindowTheme ? { setWindowTheme: options.setWindowTheme } : {}),
  };
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
  spyOnEndpoint(client.api, endpoints.listSessions).mockResolvedValue({ sessions: [] });
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <Applied />
        <AccountDialog onClose={() => {}} section="appearance" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const panel = screen.getByRole("tabpanel", { name: "Appearance" });
  return { panel, set, user: userEvent.setup(), read: () => act(read) };
}

const root = () => document.documentElement.dataset;
const kept = () => JSON.parse(localStorage.getItem(FIRST_PAINT_KEY) ?? "null") as unknown;

describe("how OwnBase looks on this device", () => {
  it("tells the desktop window's frame the theme once it is read, and each time it changes", async () => {
    const setWindowTheme = vi.fn();
    const { panel, user, read } = appearance({ theme: "light" }, { held: true, setWindowTheme });
    // The copy the page was first painted with is not the saved choice yet.
    expect(setWindowTheme).not.toHaveBeenCalled();
    read();
    await waitFor(() => expect(setWindowTheme).toHaveBeenLastCalledWith("light"));
    await user.click(within(panel).getByRole("radio", { name: /^Onyx/ }));
    await waitFor(() => expect(setWindowTheme).toHaveBeenLastCalledWith("dark"));
  });

  it("changes at once when chosen, and keeps the choice", async () => {
    const { panel, set, user } = appearance(null);
    await waitFor(() => expect(within(panel).getByRole("radio", { name: /^Onyx/ })).toBeEnabled());
    await user.click(within(panel).getByRole("radio", { name: /^White/ }));
    expect(root().theme).toBe("light");
    expect(set).toHaveBeenLastCalledWith("appearance", {
      theme: "light",
      density: "comfortable",
      textSize: "default",
    });
    await user.click(within(panel).getByRole("radio", { name: /^Compact/ }));
    expect(root().density).toBe("compact");
    expect(set).toHaveBeenLastCalledWith("appearance", {
      theme: "light",
      density: "compact",
      textSize: "default",
    });
  });

  it("makes messages larger or smaller, and nothing else (K09)", async () => {
    const { panel, set, user } = appearance({ theme: "dark", density: "comfortable" });
    await waitFor(() => expect(root().textSize).toBe("default"));
    const sizes = within(panel).getByRole("group", { name: "Text size" });
    expect(
      within(sizes)
        .getAllByRole("radio")
        .map((r) => r.parentElement?.textContent),
    ).toEqual(["Smaller", "Default", "Larger", "Largest"]);
    await user.click(within(sizes).getByRole("radio", { name: "Largest" }));
    expect(root().textSize).toBe("largest");
    expect(set).toHaveBeenLastCalledWith("appearance", {
      theme: "dark",
      density: "comfortable",
      textSize: "largest",
    });
    expect(kept()).toEqual({ theme: "dark", density: "comfortable", textSize: "largest" });
    expect(await accessibilityProblems(panel)).toEqual([]);
  });

  it("goes back and says so when the choice cannot be kept", async () => {
    const { panel, user } = appearance(
      { theme: "dark", density: "comfortable" },
      { failSave: true },
    );
    await waitFor(() => expect(within(panel).getByRole("radio", { name: /^Onyx/ })).toBeEnabled());
    await user.click(within(panel).getByRole("radio", { name: /^White/ }));
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Could not save how OwnBase looks on this device.",
    );
    expect(root().theme).toBe("dark");
    expect(within(panel).getByRole("radio", { name: /^Onyx/ })).toBeChecked();
  });
});

describe("following the device", () => {
  /** What Ctrl+K offers for the theme. */
  function ThemeCommand() {
    const command = paletteCommands(useActionContext()).find((c) => c.id === "theme");
    return <p data-testid="theme-command">{command?.label}</p>;
  }

  /** A device whose only colour-scheme answer is `prefers`, or none at all. */
  function device(prefers: "light" | "dark" | null) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: prefers !== null && query === `(prefers-color-scheme: ${prefers})`,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const bar = document.createElement("meta");
    bar.name = "theme-color";
    document.head.append(bar);
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
    renderPart(
      client,
      <>
        <Applied />
        <ThemeCommand />
      </>,
    );
    return { bar, command: screen.getByTestId("theme-command") };
  }

  it("shows White when the device asks for light, and Ctrl+K offers Onyx", async () => {
    const { bar, command } = device("light");
    await waitFor(() => expect(root().theme).toBe("system"));
    expect(command).toHaveTextContent("Switch to the Onyx theme");
    expect(bar.content).toBe("#e9e9ec");
  });
});
