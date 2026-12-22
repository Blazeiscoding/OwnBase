import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { SessionInfo, User } from "@ownbase/protocol";
import { AccountDialog, type AccountSection } from "../src/components/AccountDialog.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { workspaceParts } from "./workspaceParts.js";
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

const realNotification = globalThis.Notification;
// jsdom lays nothing out, so it has nothing to scroll into view.
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (realNotification) globalThis.Notification = realNotification;
  else delete (globalThis as { Notification?: unknown }).Notification;
});

/** A browser whose notification permission starts where the test says. */
function browserNotifications(permission: NotificationPermission) {
  const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
  globalThis.Notification = { permission, requestPermission } as unknown as typeof Notification;
  return requestPermission;
}

function settings(
  section?: AccountSection,
  kind: Platform["kind"] = "web",
  sessions: SessionInfo[] = [],
) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
  spyOnEndpoint(client.api, endpoints.listSessions).mockResolvedValue({ sessions });
  spyOnEndpoint(client.api, endpoints.myStorageUsage).mockResolvedValue({
    fileCount: 0,
    usedBytes: 0,
    largest: [],
    maxFileBytes: 10_000_000,
    workspaceRoom: null,
  });
  const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockResolvedValue({ user: sam });
  const platform: Platform = {
    kind,
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
  };
  const onSectionChange = vi.fn();
  const parts = workspaceParts(client, { shell: { platform } });
  const view = (at?: AccountSection) =>
    parts.wrap(<AccountDialog onClose={() => {}} section={at} onSectionChange={onSectionChange} />);
  const { rerender } = render(view(section));
  const dialog = screen.getByRole("dialog", { name: "Account settings" });
  return {
    client,
    dialog,
    updateMe,
    onSectionChange,
    moveTo: (at: AccountSection) => rerender(view(at)),
    user: userEvent.setup(),
  };
}

describe("account settings, a section at a time", () => {
  it("opens on your profile, and names every section as a tab", async () => {
    browserNotifications("granted");
    const { dialog } = settings();
    const tabs = within(dialog).getByRole("tablist", { name: "Account settings" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((tab) => tab.textContent),
    ).toEqual([
      "Profile",
      "Notifications",
      "Appearance",
      "Composing",
      "Voice & video",
      "Security",
      "Devices",
      "Your uploads",
    ]);
    const profile = within(tabs).getByRole("tab", { name: "Profile" });
    expect(profile).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("tabpanel", { name: "Profile" })).toContainElement(
      within(dialog).getByRole("form", { name: "Your profile" }),
    );
    // Only the chosen tab is a Tab stop.
    expect(
      within(tabs)
        .getAllByRole("tab")
        .filter((tab) => tab.tabIndex === 0),
    ).toEqual([profile]);
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("saves your profile and says so, without closing", async () => {
    const { dialog, updateMe, user } = settings("profile");
    await user.type(within(dialog).getByLabelText("Status text"), "Heads down");
    await user.click(within(dialog).getByRole("button", { name: "Save profile" }));
    expect(updateMe).toHaveBeenCalledWith({
      body: {
        displayName: "Sam Rivera",
        statusEmoji: "",
        statusText: "Heads down",
        // Typed, it stays until changed.
        statusExpiresAt: null,
        pronouns: "",
        about: "",
        title: "",
      },
    });
    // In a notice over the dialog, which stays open.
    expect(await screen.findByText("Profile saved.")).toBeVisible();
    expect(dialog).not.toHaveTextContent("Profile saved.");
    expect(dialog).toBeInTheDocument();
  });
});

describe("the notifications section", () => {
  it("turns notifications on in a browser that has not been asked", async () => {
    const requestPermission = browserNotifications("default");
    const { dialog, user } = settings("notifications");
    expect(dialog).toHaveTextContent("Notifications are off in this browser.");
    await user.click(within(dialog).getByRole("button", { name: "Turn on notifications" }));
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(dialog).toHaveTextContent("Notifications are on in this browser.");
    expect(within(dialog).queryByRole("button", { name: "Turn on notifications" })).toBeNull();
  });

  it("pauses and resumes notifications for the account, and notices when a pause ends", async () => {
    browserNotifications("granted");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 8, 26, 14, 0));
    const { client, dialog, user } = settings("notifications");
    const snooze = vi
      .spyOn(client.preferences, "snoozeNotificationsUntil")
      .mockImplementation(async (until) => {
        client.store.setState({ self: { ...sam, dndUntil: until } });
        return null;
      });
    const status = within(dialog).getByText(/A pause stops notifications/);
    expect(status).toHaveAttribute("role", "status");

    const before = Date.now();
    await user.click(within(dialog).getByRole("button", { name: "Pause for 30 minutes" }));
    const until = snooze.mock.lastCall![0]!;
    expect(until).toBeGreaterThanOrEqual(before + 30 * 60_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
    expect(status).toHaveTextContent(/^Paused until .*, on every device you use\.$/);
    expect(within(dialog).queryByRole("button", { name: "Pause for 1 hour" })).toBeNull();

    // Ending by itself reads as not paused, with nothing pressed.
    await act(async () => vi.advanceTimersByTime(30 * 60_000 + 100));
    expect(status).toHaveTextContent("A pause stops notifications");

    await user.click(within(dialog).getByRole("button", { name: /^Pause until tomorrow at / }));
    expect(snooze).toHaveBeenLastCalledWith(new Date(2026, 8, 27, 9, 0).getTime());
    await user.click(within(dialog).getByRole("button", { name: "Resume notifications" }));
    expect(snooze).toHaveBeenLastCalledWith(null);
    expect(status).toHaveTextContent("A pause stops notifications");
  });
});

describe("the account's default for what notifies (v53)", () => {
  it("is chosen on Notifications, saved at once for every device, and says when it was not", async () => {
    browserNotifications("granted");
    const { client, dialog } = settings("notifications");
    act(() => client.store.setState({ notifyDefault: "mentions" }));
    const user = userEvent.setup();
    const save = spyOnEndpoint(client.api, endpoints.setNotifyDefault)
      .mockResolvedValueOnce({ level: "all" })
      .mockRejectedValueOnce(new Error("offline"));
    const group = within(dialog).getByRole("group", { name: "Notify me about" });
    expect(
      within(group).getByRole("radio", { name: /Direct messages and mentions/ }),
    ).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: /Every message/ }));
    expect(save).toHaveBeenLastCalledWith({ body: { level: "all" } });
    expect(within(group).getByRole("radio", { name: /Every message/ })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: /^Nothing/ }));
    expect(await within(group).findByRole("alert")).toHaveTextContent("Your choice was not saved.");
    expect(within(group).getByRole("radio", { name: /Every message/ })).toBeChecked();
  });
});
