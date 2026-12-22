import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, Message, Reminder, ReminderItem, User } from "@ownbase/protocol";
import { ClientContext, OpenMessageContext, PlatformContext } from "../src/context.js";
import { ActivityPanel } from "../src/components/ActivityPanel.js";
import { MessageItem } from "../src/components/MessageItem.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { emit } from "./clientEvents.js";
import { AppNotices } from "./workspaceParts.js";
import { pointAtMessage } from "./pointAt.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/** Reminders (E4): set from a message, listed in Activity, counted and told. */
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
const sam = person("U_SAM", "Sam Rivera");
const priya = person("U_PRIYA", "Priya Shah");
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
};
const message = (id: string, text: string): Message => ({
  id,
  channelId: general.id,
  userId: priya.id,
  text,
  threadRootId: null,
  broadcast: false,
  seq: 7,
  createdAt: Date.UTC(2026, 9, 21, 9, 30),
  editedAt: null,
  nonce: null,
  replyCount: 0,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
});
const reminder = (messageId: string, remindAt: number, dueAt: number | null): Reminder => ({
  id: `R_${messageId}`,
  messageId,
  channelId: general.id,
  threadRootId: null,
  remindAt,
  dueAt,
});
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const clients: WorkspaceClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/** A client whose server answers reminders as the real one does. */
function workspace(reminders: Record<string, Reminder> = {}) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [priya.id]: priya },
    channels: { [general.id]: general },
    memberships: { [general.id]: 9 },
    status: "online",
    reminders,
  });
  const setReminder = spyOnEndpoint(client.api, endpoints.setReminder).mockImplementation(
    async ({ params: { id: messageId }, body: { at } }) => ({
      reminder: reminder(messageId, at, null),
    }),
  );
  const cancelReminder = spyOnEndpoint(client.api, endpoints.cancelReminder).mockResolvedValue({
    ok: true,
  });
  return { client, setReminder, cancelReminder, user: userEvent.setup() };
}

const tree = (client: WorkspaceClient, children: React.ReactNode) => (
  <PlatformContext.Provider value={platform}>
    <ToastProvider>
      <ConfirmProvider>
        <ClientContext.Provider value={client}>
          <OpenMessageContext.Provider value={vi.fn()}>{children}</OpenMessageContext.Provider>
        </ClientContext.Provider>
      </ConfirmProvider>
    </ToastProvider>
  </PlatformContext.Provider>
);

async function moreActions(user: ReturnType<typeof userEvent.setup>) {
  pointAtMessage();
  await user.click(screen.getByRole("button", { name: "More actions" }));
  const menu = await screen.findByRole("menu", { name: "More actions" });
  return {
    menu,
    items: within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  };
}

describe("a reminder from a message's menu", () => {
  const invoice = message("M_INVOICE", "Send the invoice by Friday");

  it("is set from a preset, then can be changed or cancelled", async () => {
    const { client, setReminder, cancelReminder, user } = workspace();
    render(tree(client, <MessageItem message={invoice} compact={false} />));

    const { menu } = await moreActions(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Remind me about this…" }));
    const popover = await screen.findByRole("dialog", { name: "Remind me" });
    const before = Date.now();
    await user.click(within(popover).getByRole("button", { name: /^In 1 hour/ }));
    expect(setReminder).toHaveBeenCalledOnce();
    const [{ params, body }] = setReminder.mock.calls[0]!;
    const { at } = body;
    expect(params.id).toBe(invoice.id);
    expect(at).toBeGreaterThanOrEqual(before + 3_600_000 - 1_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 3_600_000);
    expect(await screen.findByText(/^Reminder set for /)).toBeVisible();

    const again = await moreActions(user);
    expect(again.items).toEqual(expect.arrayContaining(["Change reminder…", "Cancel reminder"]));
    expect(again.items).not.toContain("Remind me about this…");
    await user.click(within(again.menu).getByRole("menuitem", { name: "Cancel reminder" }));
    expect(cancelReminder).toHaveBeenCalledWith({ params: { id: invoice.id } });
    await waitFor(() => expect(client.state.reminders[invoice.id]).toBeUndefined());
  });

  it("says where this device's clock is far off the workspace's, and by how much", async () => {
    const { client, user } = workspace();
    // The workspace's clock is five hours ahead: "In 20 minutes" is already past there.
    client.store.setState({ clockSkewMs: 5 * 3_600_000 });
    render(tree(client, <MessageItem message={invoice} compact={false} />));
    const { menu } = await moreActions(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Remind me about this…" }));
    const popover = await screen.findByRole("dialog", { name: "Remind me" });
    expect(within(popover).getByRole("note")).toHaveTextContent(
      "This device's clock is 5 hours behind, so this would happen 5 hours early. Set the right time in your device's settings.",
    );

    // A few seconds either way is only the time the message took to arrive.
    act(() => client.store.setState({ clockSkewMs: -3_000 }));
    expect(within(popover).queryByRole("note")).toBeNull();
    act(() => client.store.setState({ clockSkewMs: -3 * 86_400_000 }));
    expect(within(popover).getByRole("note")).toHaveTextContent(
      "This device's clock is 3 days ahead, so this would happen 3 days late.",
    );
  });

  it("says so, with a way to try again, when the server refuses", async () => {
    const { client, setReminder, user } = workspace();
    setReminder.mockRejectedValueOnce(new Error("offline"));
    render(tree(client, <MessageItem message={invoice} compact={false} />));
    const { menu } = await moreActions(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Remind me about this…" }));
    await user.click(
      within(await screen.findByRole("dialog", { name: "Remind me" })).getByRole("button", {
        name: /^In 20 minutes/,
      }),
    );
    expect(
      await screen.findByText("Could not set that reminder. Check your connection and try again."),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(setReminder).toHaveBeenCalledTimes(2));
    expect(setReminder.mock.calls[1]![0].body).toEqual(setReminder.mock.calls[0]![0].body);
  });
});

describe("Activity's reminders", () => {
  const due = message("M_DUE", "Renew the certificate");
  const later = message("M_LATER", "Book the venue");
  const items: ReminderItem[] = [
    { reminder: reminder(due.id, Date.now() - 60_000, Date.now() - 50_000), message: due },
    { reminder: reminder(later.id, Date.now() + 3_600_000, null), message: later },
  ];

  function activity(reminders: Record<string, Reminder>) {
    const setup = workspace(reminders);
    spyOnEndpoint(setup.client.api, endpoints.activity).mockResolvedValue({
      messages: [],
      nextCursor: null,
    });
    const list = spyOnEndpoint(setup.client.api, endpoints.listReminders).mockResolvedValue({
      reminders: items,
    });
    const onJump = vi.fn();
    render(
      tree(
        setup.client,
        <ActivityPanel onClose={() => {}} onJump={onJump} onOpenChannel={() => {}} />,
      ),
    );
    return { ...setup, list, onJump };
  }

  it("marks one done, changes or cancels another, and opens a message", async () => {
    const { user, cancelReminder, setReminder, onJump } = activity({
      [due.id]: items[0]!.reminder,
      [later.id]: items[1]!.reminder,
    });
    await user.click(screen.getByRole("tab", { name: /^Reminders ?1 ?due$/ }));
    const dueSection = await screen.findByRole("region", { name: "Due" });
    const upcoming = screen.getByRole("region", { name: "Upcoming" });

    await user.click(within(dueSection).getByRole("button", { name: "Mark done" }));
    expect(cancelReminder).toHaveBeenLastCalledWith({ params: { id: due.id } });
    await user.click(within(upcoming).getByRole("button", { name: "Cancel reminder" }));
    expect(cancelReminder).toHaveBeenLastCalledWith({ params: { id: later.id } });

    await user.click(within(upcoming).getByRole("button", { name: "Change reminder" }));
    const popover = await screen.findByRole("dialog", { name: "Remind me" });
    await user.click(within(popover).getByRole("button", { name: /^In 3 hours/ }));
    expect(setReminder).toHaveBeenLastCalledWith({
      params: { id: later.id },
      body: { at: expect.any(Number) },
    });

    await user.click(within(upcoming).getByText("Book the venue"));
    expect(onJump).toHaveBeenCalledWith(general.id, later.id);
  });

  it("finishes one for a double-click, though the next row's button slides under it", async () => {
    const { user, cancelReminder, onJump } = activity({
      [due.id]: items[0]!.reminder,
      [later.id]: items[1]!.reminder,
    });
    await user.click(screen.getByRole("tab", { name: /^Reminders ?1 ?due$/ }));
    const dueSection = await screen.findByRole("region", { name: "Due" });
    const upcoming = screen.getByRole("region", { name: "Upcoming" });
    await user.click(within(dueSection).getByRole("button", { name: "Mark done" }));
    // Chromium counts the click that lands on the next row as the second of two.
    for (const name of ["Cancel reminder", /Book the venue/])
      fireEvent.click(within(upcoming).getByRole("button", { name }), { detail: 2 });
    expect(cancelReminder).toHaveBeenCalledExactlyOnceWith({ params: { id: due.id } });
    expect(onJump).not.toHaveBeenCalled();
  });
});

describe("a reminder come due", () => {
  function screenWith(reminders: Record<string, Reminder>, self = sam, phone = false) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: phone && query.includes("max-width"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { client } = workspace(reminders);
    client.store.setState({ self, users: { [sam.id]: self, [priya.id]: priya } });
    writeRoute(client.baseUrl, { channelId: general.id, threadRootId: null }, "replace");
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue();
    const notify = vi.fn();
    const shown: Platform = { ...platform, notify };
    render(
      <PlatformContext.Provider value={shown}>
        <ClientContext.Provider value={client}>
          <AppNotices>
            <WorkspaceScreen
              client={client}
              platform={shown}
              onLeaveWorkspace={() => {}}
              onSignedOut={() => {}}
            />
          </AppNotices>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    return { client, notify };
  }
  const invoice = message("M_INVOICE", "Send the invoice by Friday");

  it("raises a notification, but not during Do Not Disturb", async () => {
    const { client, notify } = screenWith({});
    await screen.findByRole("button", { name: /Activity/ });
    act(() => emit(client, "reminderDue", reminder(invoice.id, 1, 2), invoice));
    expect(notify).toHaveBeenCalledWith(
      "Reminder: Priya Shah in #general",
      expect.any(String),
      expect.any(Function),
      expect.objectContaining({ tag: expect.stringContaining("reminder") }),
    );
    cleanup();

    const quiet = screenWith({}, { ...sam, dndUntil: Date.now() + 3_600_000 });
    await screen.findByRole("button", { name: /Activity/ });
    act(() => emit(quiet.client, "reminderDue", reminder(invoice.id, 1, 2), invoice));
    expect(quiet.notify).not.toHaveBeenCalled();
  });
});
