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

const current: SessionInfo = {
  id: "S_CURRENT",
  createdAt: 1_700_000_000_000,
  lastSeenAt: 1_700_000_100_000,
  expiresAt: 1_800_000_000_000,
  userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0",
  current: true,
};

const other: SessionInfo = {
  ...current,
  id: "S_OTHER",
  userAgent: "Mozilla/5.0 (Macintosh) Firefox/120.0",
  current: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function accountDialog() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
  spyOnEndpoint(client.api, endpoints.myStorageUsage).mockResolvedValue({
    fileCount: 0,
    usedBytes: 0,
    largest: [],
    maxFileBytes: 10_000_000,
    workspaceRoom: null,
  });
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
  };
  const user = userEvent.setup();
  function renderDialog(section: AccountSection = "devices") {
    render(
      workspaceParts(client, { shell: { platform } }).wrap(
        <AccountDialog onClose={() => {}} section={section} />,
      ),
    );
    const dialog = screen.getByRole("dialog", { name: "Account settings" });
    const devices =
      section === "devices"
        ? within(dialog).getByRole("region", { name: "Signed-in devices" })
        : null;
    return { dialog, devices: devices! };
  }
  return { client, user, renderDialog };
}

afterEach(() => vi.restoreAllMocks());

describe("Signed-in devices list status", () => {
  it("does not call a failed first load empty, and keeps focus through Retry to a true empty list", async () => {
    const { client, user, renderDialog } = accountDialog();
    const firstLoad = deferred<{ sessions: SessionInfo[] }>();
    const retryLoad = deferred<{ sessions: SessionInfo[] }>();
    const listSessions = spyOnEndpoint(client.api, endpoints.listSessions)
      .mockImplementationOnce(() => firstLoad.promise)
      .mockImplementationOnce(() => retryLoad.promise);
    const { dialog, devices } = renderDialog();
    const status = within(devices).getByRole("status");

    expect(status).toHaveTextContent("Loading devices…");
    expect(within(devices).queryByText(/No signed-in devices found/)).not.toBeInTheDocument();
    await act(async () => firstLoad.reject(new Error("offline")));
    expect(within(devices).getByRole("alert")).toHaveTextContent(
      "Could not load signed-in devices. Check your connection and try again.",
    );
    expect(within(devices).queryByText(/No signed-in devices found/)).not.toBeInTheDocument();

    const retry = within(devices).getByRole("button", { name: "Retry" });
    retry.focus();
    await user.keyboard("{Enter}");
    expect(listSessions).toHaveBeenCalledTimes(2);
    expect(within(devices).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Loading devices…");
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");

    await act(async () => retryLoad.resolve({ sessions: [] }));
    expect(within(devices).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("No signed-in devices found. Press Refresh to check again.");
    expect(within(devices).queryByRole("alert")).not.toBeInTheDocument();
    expect(status.parentElement).toHaveFocus();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("removes a successfully revoked device even if the follow-up list refresh fails", async () => {
    const { client, user, renderDialog } = accountDialog();
    spyOnEndpoint(client.api, endpoints.listSessions)
      .mockResolvedValueOnce({ sessions: [current, other] })
      .mockRejectedValueOnce(new Error("offline"));
    const revoke = spyOnEndpoint(client.api, endpoints.revokeSession).mockResolvedValue({
      ok: true,
    });
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => {};
    try {
      const { dialog, devices } = renderDialog();
      const list = within(devices).getByRole("list", { name: "Signed-in devices" });
      expect(await within(list).findByText("Firefox · macOS")).toBeVisible();

      await user.click(within(list).getByRole("button", { name: /Sign out Firefox · macOS/ }));
      await user.click(within(dialog).getByRole("button", { name: "Confirm sign out" }));

      expect(revoke).toHaveBeenCalledWith({ params: { id: other.id } });
      expect(await within(devices).findByRole("alert")).toHaveTextContent(
        "Could not load signed-in devices.",
      );
      expect(within(dialog).getByText("That device has been signed out.")).toBeVisible();
      expect(within(list).getByText("Chrome · Windows")).toBeVisible();
      expect(within(list).queryByText("Firefox · macOS")).not.toBeInTheDocument();
      expect(
        within(devices).queryByRole("button", { name: "Sign out all other devices" }),
      ).not.toBeInTheDocument();
    } finally {
      if (scrollIntoView) Element.prototype.scrollIntoView = scrollIntoView;
      else delete (Element.prototype as { scrollIntoView?: () => void }).scrollIntoView;
    }
  });
});
