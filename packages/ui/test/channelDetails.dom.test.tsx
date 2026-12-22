import { afterEach, describe, expect, it, vi } from "vitest";
import { act, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import { endpoints, DEFAULT_CHANNEL_PREFS, type Channel, type User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { ChannelDetailsDialog } from "../src/components/ChannelDetailsDialog.js";
import { ToastProvider } from "../src/components/Toast.js";
import { accessibilityProblems } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Channel details: each change that cannot be undone by a click asks first,
 * and a refusal is said in words rather than as the server's code.
 */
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

const lee: User = { ...alex, id: "U_LEE", handle: "lee", displayName: "Lee Park" };
const priya: User = { ...alex, id: "U_PRIYA", handle: "priya", displayName: "Priya Natarajan" };

const design: Channel = {
  id: "C_DESIGN",
  type: "public",
  name: "design",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  managerIds: [],
};

afterEach(() => vi.restoreAllMocks());

function details(channel: Channel = design, initialTab?: "members", self: User = sam) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self,
    users: { [sam.id]: sam, [alex.id]: alex, [lee.id]: lee, [priya.id]: priya },
    channels: { [channel.id]: channel },
    memberships: { [channel.id]: 0 },
    status: "online",
  });
  const api = {
    members: spyOnEndpoint(client.api, endpoints.channelMembers).mockResolvedValue({
      memberIds: [sam.id, alex.id],
    }),
    update: spyOnEndpoint(client.api, endpoints.updateChannel).mockImplementation(
      async ({ body: patch }) => ({ channel: { ...channel, ...patch } }) as never,
    ),
    leave: spyOnEndpoint(client.api, endpoints.leaveChannel).mockResolvedValue({
      ok: true,
    } as never),
    remove: spyOnEndpoint(client.api, endpoints.removeChannelMember).mockResolvedValue({
      ok: true,
    } as never),
    manager: spyOnEndpoint(client.api, endpoints.setChannelManager).mockResolvedValue({
      channel,
    } as never),
    invite: spyOnEndpoint(client.api, endpoints.inviteMember).mockResolvedValue({
      ok: true,
    } as never),
  };
  const onLeft = vi.fn();
  render(
    <ToastProvider>
      <ClientContext.Provider value={client}>
        <ChannelDetailsDialog
          channelId={channel.id}
          onClose={() => {}}
          onLeft={onLeft}
          onOpenProfile={() => {}}
          onChangeParticipants={() => {}}
          initialTab={initialTab}
        />
      </ClientContext.Provider>
    </ToastProvider>,
  );
  const dialog = within(screen.getByRole("dialog"));
  return { api, client, dialog, onLeft, user: userEvent.setup() };
}

describe("channel details", () => {
  it("shows someone who may not change the details their words, not fields locked shut", async () => {
    const { dialog } = details({ ...design, topic: "Mockups and reviews" }, undefined, alex);
    expect(dialog.queryByRole("textbox")).toBeNull();
    const about = within(dialog.getByRole("tabpanel"));
    expect(about.getByText("#design")).toBeVisible();
    expect(about.getByText("Mockups and reviews")).toBeVisible();
    // No description yet: said so, rather than an empty gap.
    expect(about.getByText("None yet")).toBeVisible();
    // Archiving is not theirs to do, so it is not explained to them either.
    expect(dialog.queryByText(/Archiving stops new messages/)).toBeNull();
    expect(dialog.queryByRole("button", { name: "Archive channel" })).toBeNull();
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);
  });

  it("says in words why a save was refused, or that the workspace could not be reached", async () => {
    const { api, dialog, user } = details();
    api.update.mockRejectedValueOnce(new ApiError(409, "name_taken", "name_taken"));
    const name = dialog.getByRole("textbox", { name: "Channel name" });
    await user.clear(name);
    await user.type(name, "general");
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    // A name in use is said under the name, with the cursor put back in it.
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Another channel already has that name.",
    );
    expect(name).toHaveFocus();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription("Another channel already has that name.");

    api.update.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "Could not save channel details. Check your connection and try again.",
    );
    expect(dialog.getByRole("alert")).not.toHaveTextContent("Failed to fetch");
    // That one is about no field, so the name is no longer marked.
    expect(name).not.toHaveAttribute("aria-invalid");
  });

  it("asks before archiving, and Cancel leaves the channel open", async () => {
    const { api, dialog, user } = details();
    await user.click(dialog.getByRole("button", { name: "Archive channel" }));
    expect(dialog.getByText("Archive #design for everyone?")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(api.update).not.toHaveBeenCalled();

    await user.click(dialog.getByRole("button", { name: "Archive channel" }));
    await user.click(dialog.getByRole("button", { name: "Confirm archive" }));
    expect(api.update).toHaveBeenCalledWith({
      params: { id: design.id },
      body: { archived: true },
    });
  });

  it("asks before leaving a private channel, which only an invitation reopens", async () => {
    const leads: Channel = { ...design, id: "C_LEADS", name: "leads", type: "private" };
    const { api, dialog, onLeft, user } = details(leads);
    await user.click(dialog.getByRole("button", { name: "Leave channel" }));
    expect(dialog.getByText(/Leave #leads\? It is private/)).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Leave channel" })).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(api.leave).not.toHaveBeenCalled();

    await user.click(dialog.getByRole("button", { name: "Leave channel" }));
    await user.click(dialog.getByRole("button", { name: "Confirm leave" }));
    expect(api.leave).toHaveBeenCalledWith({ params: { id: leads.id } });
    expect(onLeft).toHaveBeenCalledOnce();
  });

  it("asks before removing someone, saying what they keep", async () => {
    const { api, dialog, user } = details();
    await user.click(dialog.getByRole("tab", { name: /Members/ }));
    // What can be done to someone is in the menu at the end of their row.
    await user.click(await dialog.findByRole("button", { name: "Actions for Alex Chen" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from #design" }));
    expect(
      dialog.getByText(
        "Remove Alex Chen from #design? They can still read this public channel and join it again. Their messages stay.",
      ),
    ).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(api.remove).not.toHaveBeenCalled();

    api.remove.mockRejectedValueOnce(
      new ApiError(403, "channel_removal_forbidden", "channel_removal_forbidden"),
    );
    await user.click(dialog.getByRole("button", { name: "Actions for Alex Chen" }));
    await user.click(screen.getByRole("menuitem", { name: "Remove from #design" }));
    await user.click(dialog.getByRole("button", { name: "Confirm removal" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(
      "You cannot remove this person from this channel.",
    );
    expect(dialog.getByRole("tab", { name: "Members (2)" })).toBeVisible();

    await user.click(dialog.getByRole("button", { name: "Confirm removal" }));
    expect(api.remove).toHaveBeenLastCalledWith({ params: { id: design.id, userId: alex.id } });
    expect(await dialog.findByRole("tab", { name: "Members (1)" })).toBeVisible();
  });
});

describe("notification settings", () => {
  it("says when a level was not saved, shows what the workspace has, and tries again", async () => {
    const { client, dialog, user } = details();
    const save = spyOnEndpoint(client.api, endpoints.setChannelPrefs)
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(async ({ body }) => ({
        prefs: { ...DEFAULT_CHANNEL_PREFS, notifyChosen: true, ...body },
      }));
    await user.click(dialog.getByRole("tab", { name: "Notifications" }));
    const nothing = dialog.getByRole("radio", { name: /Nothing/ });
    await user.click(nothing);

    const alert = await dialog.findByRole("alert");
    expect(alert).toHaveTextContent(/not saved/);
    expect(nothing).not.toBeChecked();

    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(save).toHaveBeenLastCalledWith({
      params: { id: "C_DESIGN" },
      body: {
        notifyLevel: "nothing",
        notifyChosen: true,
      },
    });
    await vi.waitFor(() => expect(dialog.queryByRole("alert")).toBeNull());
    expect(nothing).toBeChecked();
  });
});

describe("the account's default, in a channel's notifications (v53)", () => {
  it("is offered first, chosen while the channel follows it, and named as it is now", async () => {
    const { client, dialog, user } = details();
    act(() =>
      client.store.setState({
        notifyDefault: "all",
        prefs: {
          C_DESIGN: {
            notifyLevel: "mentions",
            notifyChosen: false,
            muted: false,
            starred: false,
            sectionId: null,
            hiddenSeq: null,
          },
        },
      }),
    );
    const save = spyOnEndpoint(client.api, endpoints.setChannelPrefs).mockImplementation(
      async ({ body }) => ({
        prefs: { ...DEFAULT_CHANNEL_PREFS, notifyChosen: true, ...body },
      }),
    );
    await user.click(dialog.getByRole("tab", { name: "Notifications" }));
    const radios = dialog.getAllByRole("radio").map((r) => r.closest("label")!.textContent);
    expect(radios[0]).toMatch(/^Use my defaultNow: every message\./);
    expect(dialog.getByRole("radio", { name: /Use my default/ })).toBeChecked();
    // Following it, the channel's own stored level is not shown as chosen.
    expect(dialog.getByRole("radio", { name: /Direct messages and mentions/ })).not.toBeChecked();

    await user.click(dialog.getByRole("radio", { name: /^Nothing/ }));
    expect(save).toHaveBeenLastCalledWith({
      params: { id: "C_DESIGN" },
      body: {
        notifyLevel: "nothing",
        notifyChosen: true,
      },
    });
    await vi.waitFor(() => expect(dialog.getByRole("radio", { name: /^Nothing/ })).toBeChecked());
    await user.click(dialog.getByRole("radio", { name: /Use my default/ }));
    expect(save).toHaveBeenLastCalledWith({
      params: { id: "C_DESIGN" },
      body: { notifyChosen: false },
    });
    await vi.waitFor(() =>
      expect(dialog.getByRole("radio", { name: /Use my default/ })).toBeChecked(),
    );
  });
});

describe("adding someone to a channel", () => {
  it("finds them by name or handle, adds with Enter, and says so", async () => {
    const { api, dialog, user } = details(design, "members");
    const box = await dialog.findByRole("combobox", { name: "Add someone" });
    expect(box).toHaveFocus();
    // Everyone not in it yet, before anything is typed.
    const options = () =>
      within(dialog.getByRole("listbox", { name: "People to add" }))
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-label"));
    expect(options()).toEqual(["Lee Park @lee", "Priya Natarajan @priya"]);
    await user.type(box, "@pri");
    expect(options()).toEqual(["Priya Natarajan @priya"]);
    await user.keyboard("{Enter}");
    expect(api.invite).toHaveBeenCalledWith({
      params: { id: "C_DESIGN" },
      body: { userId: "U_PRIYA" },
    });
    expect(await screen.findByText("Added Priya Natarajan to #design.")).toBeInTheDocument();
    expect(box).toHaveValue("");
    expect(options()).toEqual(["Lee Park @lee"]);
    expect(await accessibilityProblems(screen.getByRole("dialog"))).toEqual([]);
  });
});
