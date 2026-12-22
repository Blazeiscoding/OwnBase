import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { Channel, ScheduledMessage, User } from "@ownbase/protocol";
import { describe, expect, it } from "vitest";
import { ScheduledPanel } from "../src/components/ScheduledPanel.js";
import { ClientContext } from "../src/context.js";
import { chooseTime } from "./chooseTime.js";
import { endpoints } from "@ownbase/protocol";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * The Scheduled panel: its first load, a failed load and Refresh, keeping
 * itself current, and each change it makes asking first and saying when it
 * could not be confirmed.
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

const design: Channel = {
  id: "C_DESIGN",
  type: "public",
  name: "design",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  memberIds: [sam.id],
};

const queued = (id: string, text: string, hours = 2): ScheduledMessage =>
  ({
    id,
    channelId: design.id,
    userId: sam.id,
    text,
    threadRootId: null,
    fileIds: [],
    sendAt: Date.now() + hours * 3600_000,
    status: "queued",
    failureReason: null,
    attempts: 0,
    messageId: null,
    repeat: null,
  }) as unknown as ScheduledMessage;

function renderPanel(list: () => Promise<{ scheduled: ScheduledMessage[] }>) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: { [design.id]: design },
    status: "online",
  });
  const api = {
    list: spyOnEndpoint(client.api, endpoints.listScheduled).mockImplementation(list),
    cancel: spyOnEndpoint(client.api, endpoints.cancelScheduled).mockResolvedValue({
      ok: true,
    } as never),
    reschedule: spyOnEndpoint(client.api, endpoints.rescheduleMessage).mockImplementation(
      async ({ params: { id }, body: { sendAt } }) => ({
        scheduled: { ...queued(id as string, "moved"), sendAt },
      }),
    ),
    edit: spyOnEndpoint(client.api, endpoints.editScheduledMessage).mockImplementation(
      async ({ params: { id }, body: { text } }) => ({
        scheduled: { ...queued(id as string, text) },
      }),
    ),
  };
  render(
    <ClientContext.Provider value={client}>
      <ScheduledPanel onClose={() => {}} onJump={() => {}} />
    </ClientContext.Provider>,
  );
  const panel = screen.getByRole("complementary", { name: "Scheduled messages" });
  return { client, api, panel };
}

describe("the Scheduled panel", () => {
  it("reads the queue again when the server says it changed, as on another device (UX-08)", async () => {
    let queue = [queued("S1", "Standup notes")];
    const { panel, api, client } = renderPanel(async () => ({ scheduled: queue }));
    await within(panel).findByText("Standup notes");
    expect(api.list).toHaveBeenCalledTimes(1);

    queue = [queued("S1", "Standup notes"), queued("S2", "Queued on the phone", 3)];
    act(() => client.store.setState({ scheduledChanges: client.state.scheduledChanges + 1 }));
    expect(await within(panel).findByText("Queued on the phone")).toBeVisible();
    expect(api.list).toHaveBeenCalledTimes(2);

    // Sent on time: it leaves the list as the server says so.
    queue = [queued("S2", "Queued on the phone", 3)];
    act(() => client.store.setState({ scheduledChanges: client.state.scheduledChanges + 1 }));
    await waitFor(() => expect(within(panel).queryByText("Standup notes")).toBeNull());
  });

  it("asks before removing a message, and Keep as is leaves it", async () => {
    const user = userEvent.setup();
    const { panel, api } = renderPanel(async () => ({
      scheduled: [queued("S1", "Standup notes")],
    }));
    await within(panel).findByText("Standup notes");
    await user.click(within(panel).getByRole("button", { name: "Remove" }));
    expect(within(panel).getByText("Remove this scheduled message?")).toBeVisible();
    await user.click(within(panel).getByRole("button", { name: "Keep as is" }));
    expect(api.cancel).not.toHaveBeenCalled();
    expect(within(panel).queryByText("Remove this scheduled message?")).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Remove" }));
    await user.click(within(panel).getByRole("button", { name: "Remove message" }));
    expect(api.cancel).toHaveBeenCalledWith({ params: { id: "S1" } });
    await waitFor(() => expect(within(panel).queryByText("Standup notes")).toBeNull());
  });

  it("asks before sending now, and sends at once when confirmed", async () => {
    const user = userEvent.setup();
    const { panel, api } = renderPanel(async () => ({
      scheduled: [queued("S1", "Standup notes")],
    }));
    await within(panel).findByText("Standup notes");
    await user.click(within(panel).getByRole("button", { name: "Send now" }));
    expect(within(panel).getByText("Send this message now?")).toBeVisible();
    const before = Date.now();
    await user.click(within(panel).getAllByRole("button", { name: "Send now" }).at(-1)!);
    expect(api.reschedule).toHaveBeenCalledOnce();
    const [
      {
        params: { id },
        body: { sendAt },
      },
    ] = api.reschedule.mock.calls[0]!;
    expect(id).toBe("S1");
    expect(sendAt).toBeGreaterThanOrEqual(before);
    expect(sendAt).toBeLessThanOrEqual(Date.now());
  });

  it("refuses a new time in the past, and moves a message to a future one", async () => {
    const user = userEvent.setup();
    const { panel, api } = renderPanel(async () => ({
      scheduled: [queued("S1", "Standup notes")],
    }));
    await within(panel).findByText("Standup notes");
    await user.click(within(panel).getByRole("button", { name: "Change time" }));
    const named = { name: "New date and time", inside: panel };
    const field = await chooseTime("2001-01-01", "09:00", named);
    // The field's minimum stops a browser submitting this; the panel checks
    // again for one that does not validate, or a time that passed meanwhile.
    fireEvent.submit(field.closest("form")!);
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Choose a time in the future.",
    );
    expect(api.reschedule).not.toHaveBeenCalled();

    await chooseTime("2099-01-05", "09:00", named);
    await user.click(within(panel).getByRole("button", { name: "Save time" }));
    expect(api.reschedule).toHaveBeenCalledWith({
      params: { id: "S1" },
      body: { sendAt: new Date("2099-01-05T09:00").getTime() },
    });
  });

  it("edits the text against what it started from, and keeps the draft when another device changed it", async () => {
    const user = userEvent.setup();
    let queue = [queued("S1", "Standup notes")];
    const { panel, api, client } = renderPanel(async () => ({ scheduled: queue }));
    await within(panel).findByText("Standup notes");
    await user.click(within(panel).getByRole("button", { name: "Edit text" }));
    const box = within(panel).getByLabelText("Edit scheduled text");
    await user.clear(box);
    await user.type(box, "Standup moved to 10");

    api.edit.mockRejectedValueOnce(new ApiError(409, "scheduled_changed"));
    queue = [queued("S1", "Standup at 9:30")];
    await user.click(within(panel).getByRole("button", { name: "Save text" }));
    expect(api.edit).toHaveBeenCalledWith({
      params: { id: "S1" },
      body: { text: "Standup moved to 10", expectedText: "Standup notes" },
    });
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "The text changed on another device, so this edit was not saved. Your edit is still here.",
    );
    // It reads the queue again by itself, to show what the other device wrote.
    expect(
      await within(panel).findByText(/The scheduled text changed somewhere else/),
    ).toBeVisible();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(box).toHaveValue("Standup moved to 10");
    expect(client.state.drafts["C_DESIGN:scheduled-edit:S1"]).toBe(
      JSON.stringify({ text: "Standup moved to 10" }),
    );

    await user.click(within(panel).getByRole("button", { name: "Save text" }));
    await waitFor(() => expect(within(panel).queryByLabelText("Edit scheduled text")).toBeNull());
    expect(within(panel).getByText("Standup moved to 10")).toBeVisible();
    expect(client.state.drafts).not.toHaveProperty(["C_DESIGN:scheduled-edit:S1"]);
  });
});
