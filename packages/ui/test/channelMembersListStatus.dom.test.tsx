import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { ChannelDetailsDialog } from "../src/components/ChannelDetailsDialog.js";
import { AppNotices } from "./workspaceParts.js";
import { accessibilityProblems } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const sam: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "owner",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};

const alex: User = {
  ...sam,
  id: "U_ALEX",
  handle: "alex",
  displayName: "Alex Chen",
  role: "member",
};

const channel: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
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

function membersDialog() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [alex.id]: alex },
    channels: { [channel.id]: channel },
    status: "online",
  });
  const user = userEvent.setup();
  async function renderMembers() {
    render(
      <ClientContext.Provider value={client}>
        <AppNotices>
          <ChannelDetailsDialog
            channelId={channel.id}
            onClose={() => {}}
            onLeft={() => {}}
            onOpenProfile={() => {}}
            onChangeParticipants={() => {}}
          />
        </AppNotices>
      </ClientContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "#general" });
    await user.click(within(dialog).getByRole("tab", { name: "Members" }));
    return dialog;
  }
  return { client, user, renderMembers };
}

afterEach(() => vi.restoreAllMocks());

describe("Channel members list status", () => {
  it("does not report zero members before the first load succeeds, and recovers from failure", async () => {
    const { client, user, renderMembers } = membersDialog();
    const firstLoad = deferred<{ memberIds: string[] }>();
    const retryLoad = deferred<{ memberIds: string[] }>();
    const channelMembers = spyOnEndpoint(client.api, endpoints.channelMembers)
      .mockImplementationOnce(() => firstLoad.promise)
      .mockImplementationOnce(() => retryLoad.promise);
    const dialog = await renderMembers();
    const status = within(dialog).getByRole("status");

    expect(status).toHaveTextContent("Loading members…");
    expect(within(dialog).getByRole("tab", { name: "Members" })).toBeVisible();
    expect(within(dialog).queryByText(/No members showed up/)).not.toBeInTheDocument();

    await act(async () => firstLoad.reject(new Error("offline")));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Could not load members. Check your connection and try again.",
    );
    expect(within(dialog).getByRole("tab", { name: "Members" })).toBeVisible();
    expect(within(dialog).queryByText(/No members showed up/)).not.toBeInTheDocument();

    const retry = within(dialog).getByRole("button", { name: "Retry" });
    retry.focus();
    await user.keyboard("{Enter}");
    expect(channelMembers).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Loading members…");
    expect(retry).toHaveFocus();
    expect(retry).toHaveAttribute("aria-disabled", "true");
    expect(within(dialog).getByRole("tab", { name: "Members" })).toBeVisible();

    await act(async () => retryLoad.resolve({ memberIds: [] }));
    expect(within(dialog).getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("No members showed up. Press Refresh members to check again.");
    expect(within(dialog).getByRole("tab", { name: "Members (0)" })).toBeVisible();
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(status.parentElement).toHaveFocus();
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });
});
