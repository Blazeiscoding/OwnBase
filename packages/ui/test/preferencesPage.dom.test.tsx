import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { User } from "@ownbase/protocol";
import { AccountDialog, type AccountSection } from "../src/components/AccountDialog.js";
import { SECTION_LABELS, SETTINGS } from "../src/lib/settingsSearch.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { workspaceParts } from "./workspaceParts.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Account settings as a window (UX-60): its own list of sections beside the
 * section, a search that goes to a setting, and a quiet "Saved" once a choice
 * that saves itself is kept.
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

// jsdom lays nothing out, so it has nothing to scroll into view.
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function page(
  options: {
    section?: AccountSection;
    kind?: Platform["kind"];
    save?: () => Promise<void>;
    /** Holds the account's email address back until it settles. */
    emailAnswer?: Promise<void>;
  } = {},
) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  // A server that blocks (E12), so Security lists blocked people.
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online", blocked: [] });
  spyOnEndpoint(client.api, endpoints.listSessions).mockResolvedValue({ sessions: [] });
  // A workspace that sends email, so Security has the email address.
  spyOnEndpoint(client.api, endpoints.serverInfo).mockResolvedValue({
    app: "ownbase",
    protocolVersion: 2,
    serverVersion: "0.0.0-test",
    workspaceName: "Rocket Team",
    userCount: 1,
    requiresInvite: false,
    accessPolicy: "account_required",
    workspaceCopies: false,
    iconVersion: null,
    requiresClaim: false,
    email: true,
  });
  spyOnEndpoint(client.api, endpoints.emailAddress).mockImplementation(async () => {
    await options.emailAnswer;
    return { email: null, verifiedAt: null, pending: null };
  });
  spyOnEndpoint(client.api, endpoints.myStorageUsage).mockResolvedValue({
    fileCount: 0,
    usedBytes: 0,
    largest: [],
    maxFileBytes: 10_000_000,
    workspaceRoom: null,
  });
  const platform: Platform = {
    kind: options.kind ?? "web",
    storage: { get: async () => null, set: options.save ?? (async () => {}) },
    notify: () => {},
  };
  const onClose = vi.fn();
  render(
    workspaceParts(client, { shell: { platform } }).wrap(
      <AccountDialog onClose={onClose} section={options.section} />,
    ),
  );
  const settings = screen.getByRole("dialog", { name: "Account settings" });
  return {
    settings,
    onClose,
    search: within(settings).getByRole("searchbox", { name: "Search settings" }),
    user: userEvent.setup(),
  };
}

describe("Account settings as a window", () => {
  it("is a window over the workspace, as the other dialogs are, with its own list of sections beside the section", async () => {
    const { settings, onClose, user } = page();
    // The dialogs' raised surface, arriving as they do, over their dimmed backdrop.
    expect(settings).toHaveClass("settings-window", "dialog-surface", "animate-pop-in");
    expect(settings.parentElement).toHaveClass("settings-backdrop", "dialog-backdrop");
    // The section's name heads it, under the window's own, and stays above what scrolls.
    const panel = within(settings).getByRole("tabpanel", { name: "Profile" });
    const heading = within(panel).getByRole("heading", { name: "Profile" });
    expect(heading).toBeVisible();
    expect(panel.querySelector(".dialog-scroll")).not.toContainElement(heading);
    expect(within(settings).getByRole("heading", { name: "Account settings" })).toBeVisible();
    expect(settings).toHaveTextContent("Sam Rivera · @sam");
    expect(await accessibilityProblems(settings)).toEqual([]);

    // One close button, in the window's corner; Escape works too.
    const close = within(settings).getByRole("button", { name: "Close" });
    expect(close).toHaveClass("settings-close");
    await user.click(close);
    expect(onClose).toHaveBeenCalledOnce();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("searching settings", () => {
  it("finds a setting by what people call it, and goes to it in its section", async () => {
    const { settings, search, user } = page();
    await user.type(search, "dark");
    const found = within(settings).getByRole("list", { name: "Settings found" });
    expect(within(settings).queryByRole("tablist")).toBeNull();
    const theme = within(found).getByRole("button", { name: /^Theme/ });
    expect(theme).toHaveTextContent("ThemeAppearance");

    await user.click(theme);
    expect(within(settings).getByRole("tab", { name: "Appearance" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(search).toHaveValue("");
    expect(within(settings).getByRole("tablist")).toBeVisible();
    const group = within(settings).getByRole("group", { name: "Theme" });
    expect(group).toContainElement(document.activeElement as HTMLElement);
    expect(group).toHaveClass("setting-found");
  });

  it("goes to the first setting found on Enter, and Escape clears the search before it closes the window", async () => {
    const { settings, search, onClose, user } = page();
    await user.type(search, "pass{Enter}");
    expect(within(settings).getByRole("tab", { name: "Security" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(settings).getByLabelText("Current password")).toHaveFocus();

    await user.type(search, "zebra");
    expect(within(settings).getByRole("status")).toHaveTextContent("No settings match “zebra”.");
    await user.keyboard("{Escape}");
    expect(search).toHaveValue("");
    expect(onClose).not.toHaveBeenCalled();
    expect(within(settings).getByRole("tablist")).toBeVisible();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("goes to every setting it can find, in the section that has it", async () => {
    // Speaker shows only where the browser can choose one, which jsdom cannot,
    // and Updates only in the desktop app (updates.dom.test.tsx).
    const { settings, search, user } = page();
    for (const setting of SETTINGS.filter(
      (s) => s.label !== "Speaker" && s.section !== "updates",
    )) {
      await user.clear(search);
      await user.click(search);
      await user.paste(setting.label);
      const found = within(settings).getByRole("list", { name: "Settings found" });
      await user.click(
        within(found).getByRole("button", {
          name: `${setting.label}${SECTION_LABELS[setting.section]}`,
        }),
      );
      const panel = within(settings).getByRole("tabpanel", {
        name: SECTION_LABELS[setting.section],
      });
      // Focus lands at the setting, rather than staying on its tab.
      const marked = panel.querySelector(".setting-found");
      expect(marked).toHaveAttribute("data-setting", setting.id);
      await waitFor(() => expect(marked).toContainElement(document.activeElement as HTMLElement));
    }
  });

  it("goes to a setting that shows once its section has asked the workspace", async () => {
    // The email address shows only once the workspace answers, as over a real network.
    let answer = () => {};
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { settings, search, user } = page({ emailAnswer: late });
    await user.type(search, "email");
    await user.click(within(settings).getByRole("button", { name: /^Email address/ }));
    // Until then, the section it is in.
    expect(within(settings).getByRole("tab", { name: "Security" })).toHaveFocus();
    await act(async () => answer());
    const marked = await waitFor(() => {
      const found = settings.querySelector(".setting-found");
      expect(found).toHaveAttribute("data-setting", "email");
      return found!;
    });
    expect(marked).toContainElement(document.activeElement as HTMLElement);
  });
});

describe("saying Saved", () => {
  it("says Saved quietly once a theme is kept, and then lets it go", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { settings, user } = page({ section: "appearance" });
    const white = await within(settings).findByRole("radio", { name: /^White/ });
    await waitFor(() => expect(white).toBeEnabled());
    await user.click(white);
    expect(await within(settings).findByText("Saved")).toBeVisible();
    await act(async () => vi.advanceTimersByTime(2100));
    expect(within(settings).queryByText("Saved")).toBeNull();
  });
});
