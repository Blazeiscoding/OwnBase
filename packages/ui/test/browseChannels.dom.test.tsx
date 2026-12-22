import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { BrowseChannelsDialog } from "../src/components/dialogs.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Browse channels: active and archived are two tabs, a channel is found by
 * what it is about as well as its name, and a join that fails says so.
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

function room(id: string, name: string, extra: Partial<Channel> = {}): Channel {
  return {
    id,
    type: "public",
    name,
    topic: "",
    description: "",
    creatorId: sam.id,
    archived: false,
    createdAt: 0,
    ...extra,
  };
}

const general = room("C_GENERAL", "general");
const design = room("C_DESIGN", "design", { description: "Mockups and critique" });
const secret = room("C_SECRET", "launch", { type: "private" });
const old = room("C_OLD", "old-project", { archived: true });

afterEach(() => vi.restoreAllMocks());

function browse(memberCounts?: Record<string, number>) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: Object.fromEntries([general, design, secret, old].map((c) => [c.id, c])),
    memberships: { [general.id]: 0, [secret.id]: 0 },
    status: "online",
  });
  const join = spyOnEndpoint(client.api, endpoints.joinChannel);
  spyOnEndpoint(client.api, endpoints.listChannels).mockResolvedValue({
    channels: [],
    memberCounts: memberCounts ?? {},
  });
  const onOpen = vi.fn();
  render(
    <ClientContext.Provider value={client}>
      <BrowseChannelsDialog onClose={() => {}} onOpen={onOpen} />
    </ClientContext.Provider>,
  );
  const dialog = within(screen.getByRole("dialog"));
  const names = () =>
    dialog.queryAllByRole("listitem").map((row) => row.querySelector(".font-medium")?.textContent);
  return { dialog, join, names, onOpen, user: userEvent.setup() };
}

describe("browse channels", () => {
  it("lists active channels, and archived ones on a tab of their own", async () => {
    const { dialog, names, user } = browse();
    // It opens in the filter.
    expect(dialog.getByRole("textbox", { name: "Filter channels" })).toHaveFocus();
    expect(dialog.getByRole("tab", { name: "Active" })).toHaveAttribute("aria-selected", "true");
    expect(names()).toEqual(["design", "general", "launch"]);
    expect(dialog.getByText("Private")).toBeInTheDocument();
    // The tabs and the filter stay over the channels, which are what scrolls.
    const scroller = document.querySelector(".dialog-scroll")!;
    expect(scroller).toContainElement(dialog.getByRole("button", { name: /#design$/ }));
    expect(scroller).not.toContainElement(dialog.getByRole("tablist"));
    expect(scroller).not.toContainElement(dialog.getByRole("textbox", { name: "Filter channels" }));

    await user.click(dialog.getByRole("tab", { name: "Archived (1)" }));
    expect(names()).toEqual(["old-project"]);
    expect(dialog.getByRole("button", { name: "Open #old-project" })).toBeVisible();
  });

  it("opens a channel once joined, and says so when joining fails", async () => {
    const { dialog, join, onOpen, user } = browse();
    join.mockRejectedValueOnce(new Error("offline"));
    await user.click(dialog.getByRole("button", { name: "Join #design" }));
    expect(dialog.getByRole("alert")).toHaveTextContent(
      "Could not join #design. Check your connection and try again.",
    );
    expect(onOpen).not.toHaveBeenCalled();

    join.mockResolvedValueOnce({ ok: true });
    await user.click(dialog.getByRole("button", { name: "Join #design" }));
    expect(join).toHaveBeenLastCalledWith({ params: { id: design.id } });
    expect(onOpen).toHaveBeenCalledWith(design.id);
  });
});
