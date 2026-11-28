import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient, type PendingMessage } from "@ownbase/client-core";
import type { Channel, Timeout, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ChannelDetailsDialog } from "../src/components/ChannelDetailsDialog.js";
import { Composer } from "../src/components/Composer.js";
import { PeopleDialog } from "../src/components/PeopleDialog.js";
import { ToastProvider } from "../src/components/Toast.js";
import { Navigation, NavigationContext } from "../src/lib/navigation.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { QUEUED } from "./sendAnswers.js";

/**
 * Slowmode and time outs (K24) as people meet them: the composer keeps a
 * message slowmode holds and counts down, a time out stands in for the
 * composer, and managers and admins set both.
 */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role,
  canInvite: role !== "member",
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const maya = person("U_MAYA", "Maya", "owner");
const sam = person("U_SAM", "Sam", "member");
const alex = person("U_ALEX", "Alex", "member");
const room = (id: string, name: string, over: Partial<Channel> = {}): Channel => ({
  id,
  type: "public",
  name,
  topic: "",
  description: "",
  creatorId: maya.id,
  archived: false,
  createdAt: 0,
  managerIds: [],
  ...over,
});
const general = room("C_GENERAL", "general", { slowmodeSeconds: 30 });
const dm = (id: string, other: User): Channel => ({
  ...room(id, ""),
  type: "dm",
  memberIds: [sam.id, other.id],
});
const withMaya = dm("D_MAYA", maya);
const withAlex = dm("D_ALEX", alex);

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function client(self: User, over: { timeout?: Timeout; pending?: PendingMessage[] } = {}) {
  const workspace = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(workspace);
  workspace.store.setState({
    self,
    users: { [maya.id]: maya, [sam.id]: sam, [alex.id]: alex },
    channels: { [general.id]: general, [withMaya.id]: withMaya, [withAlex.id]: withAlex },
    memberships: { [general.id]: 0, [withMaya.id]: 0, [withAlex.id]: 0 },
    status: "online",
    workspaceName: "Rocket Team",
    clockSkewMs: 0,
    timeout: over.timeout ?? null,
    pending: over.pending ?? [],
  });
  return workspace;
}

/** A message of Sam's to #general that went `ago` ms back and is still on its way. */
const sentAgo = (ago: number): PendingMessage => ({
  nonce: "N_FIRST",
  channelId: general.id,
  threadRootId: null,
  broadcast: false,
  text: "first",
  userId: sam.id,
  createdAt: Date.now() - ago,
  failed: false,
  failureReason: null,
  attachments: [],
  uploadProgress: null,
});

async function composer(workspace: WorkspaceClient, channelId = general.id) {
  const send = vi.spyOn(workspace, "send").mockReturnValue(QUEUED);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={workspace}>
        <Composer channelId={channelId} placeholder="Message" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { send, user: userEvent.setup() };
}

describe("slowmode in the composer", () => {
  it("keeps a message sent inside the window, counts down, and sends only when pressed again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    const workspace = client(sam, { pending: [sentAgo(12_000)] });
    const { send, user } = await composer(workspace);
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    await waitFor(() => expect(box).toBeEnabled());
    expect(await screen.findByText("You can send again in 18 s.")).toBeVisible();

    await user.type(box, "second{Enter}");
    expect(send).not.toHaveBeenCalled();
    expect(box).toHaveValue("second");
    expect(screen.getByRole("alert")).toHaveTextContent("You can send again in 18 s.");

    // When the wait is over it says so, and nothing goes by itself.
    act(() => void vi.setSystemTime(Date.now() + 18_000));
    expect(await screen.findByText("Slowmode is on: one message every 30 seconds.")).toBeVisible();
    expect(send).not.toHaveBeenCalled();
    await user.type(box, "{Enter}");
    expect(send).toHaveBeenCalledWith(general.id, "second", expect.anything());
  });

  it("says slowmode is on before anyone waits, and does not hold a manager", async () => {
    const { send, user } = await composer(client(maya, { pending: [sentAgo(1_000)] }));
    expect(await screen.findByText("Slowmode is on: one message every 30 seconds.")).toBeVisible();
    const box = screen.getByRole("textbox", { name: "Message" });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, "go{Enter}");
    expect(send).toHaveBeenCalled();
  });
});

describe("a time out", () => {
  const timeout = { until: Date.now() + 2 * 3600_000, reason: "Spamming links" };

  it("stands in for the composer, with its end and its reason", async () => {
    const workspace = client(sam, { timeout });
    const { container } = render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={workspace}>
          <Composer channelId={general.id} placeholder="Message" />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    expect(
      await screen.findByText(/^You're timed out until .+\. You can still read\.$/),
    ).toBeVisible();
    expect(screen.getByText("Reason: Spamming links")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(await accessibilityProblems(container)).toEqual([]);

    // Ended early, the composer is back.
    act(() => workspace.store.setState({ timeout: null }));
    expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();

    // And at its end, though nothing says so.
    act(() => workspace.store.setState({ timeout: { until: Date.now() + 300 } }));
    expect(await screen.findByText(/^You're timed out until/)).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
  });

  it("leaves the composer in a direct message with the owner, not with a member", async () => {
    await composer(client(sam, { timeout }), withMaya.id);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
    cleanup();
    await composer(client(sam, { timeout }), withAlex.id);
    expect(await screen.findByText(/^You're timed out until/)).toBeVisible();
  });
});

describe("Channel details, Slowmode", () => {
  function details(self: User) {
    const workspace = client(self);
    vi.spyOn(workspace.api, "channelMembers").mockResolvedValue({ memberIds: [maya.id, sam.id] });
    const update = vi
      .spyOn(workspace.api, "updateChannel")
      .mockImplementation(async (_id, patch) => ({ channel: { ...general, ...patch } }) as never);
    render(
      <ToastProvider>
        <ClientContext.Provider value={workspace}>
          <ChannelDetailsDialog
            channelId={general.id}
            onClose={() => {}}
            onLeft={() => {}}
            onOpenProfile={() => {}}
            onChangeParticipants={() => {}}
          />
        </ClientContext.Provider>
      </ToastProvider>,
    );
    return { dialog: within(screen.getByRole("dialog")), update, user: userEvent.setup() };
  }

  it("offers the waits to whoever manages the channel", async () => {
    const { dialog, update, user } = details(maya);
    const choice = dialog.getByRole("combobox", { name: "Slowmode" });
    expect(choice).toHaveValue("30");
    expect(
      within(choice)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Off", "5 s", "30 s", "1 min", "5 min", "15 min", "1 h"]);
    await user.selectOptions(choice, "5 min");
    expect(update).toHaveBeenCalledWith(general.id, { slowmodeSeconds: 300 });
  });

  it("is said, not offered, to someone who does not manage it", () => {
    const { dialog } = details(sam);
    expect(dialog.queryByRole("combobox", { name: "Slowmode" })).toBeNull();
    expect(dialog.getByText("One message every 30 seconds.")).toBeVisible();
  });
});

describe("People, Time out", () => {
  async function people(timeout?: Timeout) {
    const workspace = client(maya);
    vi.spyOn(workspace.api, "listAllUsers").mockResolvedValue({
      users: [maya, sam].map((u) => ({
        ...u,
        lastSeenAt: null,
        twoStep: false,
        ...(u === sam && timeout ? { timeout } : {}),
      })),
    });
    vi.spyOn(workspace.api, "listAudit").mockResolvedValue({ entries: [], nextCursor: null });
    const timeOut = vi
      .spyOn(workspace.api, "timeOutUser")
      .mockImplementation(async (_id, { seconds, reason }) => ({
        timeout: seconds
          ? { until: Date.now() + seconds * 1000, ...(reason ? { reason } : {}) }
          : null,
      }));
    render(
      <ClientContext.Provider value={workspace}>
        <NavigationContext.Provider
          value={new Navigation(workspace, workspace.baseUrl, { channelId: null })}
        >
          <PeopleDialog onClose={() => {}} />
        </NavigationContext.Provider>
      </ClientContext.Provider>,
    );
    const root = screen.getByRole("dialog", { name: "People" });
    await within(root).findByText("@sam");
    return { dialog: within(root), root, timeOut, user: userEvent.setup() };
  }

  it("times a member out for as long as chosen, with a reason", async () => {
    const { dialog, root, timeOut, user } = await people();
    const row = dialog.getByText("@sam").closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Actions for Sam" }));
    await user.click(screen.getByRole("menuitem", { name: "Time out" }));
    expect(dialog.getByRole("heading", { name: "Time out Sam?" })).toBeVisible();
    expect(dialog.getByRole("radio", { name: "1 hour" })).toBeChecked();
    expect(await accessibilityProblems(root)).toEqual([]);
    await user.click(dialog.getByRole("radio", { name: "1 day" }));
    await user.type(dialog.getByRole("textbox", { name: "Reason (optional)" }), "Spamming links");
    await user.click(dialog.getByRole("button", { name: "Time out" }));
    expect(timeOut).toHaveBeenCalledWith(sam.id, { seconds: 86_400, reason: "Spamming links" });
    expect(
      await dialog.findByText(/^Sam is timed out until tomorrow at .+\. They can still read\.$/),
    ).toHaveAttribute("role", "status");
    expect(dialog.getByText("@sam").closest("li")).toHaveTextContent(/timed out until tomorrow/);
  });

  it("ends one early, and offers neither to an owner", async () => {
    const { dialog, timeOut, user } = await people({ until: Date.now() + 3600_000 });
    const row = dialog.getByText("@sam").closest("li")!;
    expect(row).toHaveTextContent("timed out until");
    await user.click(within(row).getByRole("button", { name: "Actions for Sam" }));
    await user.click(screen.getByRole("menuitem", { name: "End time out" }));
    expect(timeOut).toHaveBeenCalledWith(sam.id, { seconds: 0 });
    expect(
      await dialog.findByText("Sam's time out has ended. They can post again."),
    ).toHaveAttribute("role", "status");
    expect(dialog.getByText("@sam").closest("li")).not.toHaveTextContent("timed out");
    // The owner's own row offers nothing at all.
    expect(within(dialog.getByText("@maya").closest("li")!).queryByRole("button")).toBeNull();
  });
});
