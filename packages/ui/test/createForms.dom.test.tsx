import { describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { NewChannelDialog, NewDmDialog } from "../src/components/dialogs.js";
import { accessibilityProblems } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * Creating a channel and starting a conversation: the buttons stay usable and
 * say what is missing, rather than greying out without a reason.
 */
const person = (id: string, handle: string, displayName: string): User => ({
  id,
  handle,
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

const channel = (name: string, type: Channel["type"] = "public"): Channel => ({
  id: `C_${name}`,
  type,
  name,
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
});

function workspace() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const sam = person("U_SAM", "sam", "Sam Rivera");
  client.store.setState({
    self: sam,
    users: {
      U_SAM: sam,
      U_ALEX: person("U_ALEX", "alex", "Alex Chen"),
      U_PRIYA: person("U_PRIYA", "priya", "Priya Natarajan"),
    },
    status: "online",
  });
  return client;
}

describe("a new channel", () => {
  it("says a name is missing, then creates the channel it previews", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const create = spyOnEndpoint(client.api, endpoints.createChannel).mockImplementation(
      async ({ body }) => ({
        channel: channel("name" in body ? body.name : "", body.type),
      }),
    );
    const onCreated = vi.fn();
    render(
      <ClientContext.Provider value={client}>
        <NewChannelDialog onClose={() => {}} onCreated={onCreated} />
      </ClientContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "New channel" });
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveFocus();
    await user.click(within(dialog).getByRole("button", { name: "Create channel" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Give the channel a name.");
    expect(name).toHaveFocus();
    expect(create).not.toHaveBeenCalled();

    await user.type(name, "Launch Week");
    expect(dialog).toHaveTextContent("It will be #launch-week.");
    await user.type(within(dialog).getByLabelText(/What is it for/), "Planning the launch");
    await user.click(within(dialog).getByRole("radio", { name: /Private/ }));
    expect(await accessibilityProblems(dialog)).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Create #launch-week" }));
    expect(create).toHaveBeenCalledWith({
      body: {
        type: "private",
        name: "launch-week",
        description: "Planning the launch",
      },
    });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ name: "launch-week" }));
  });
});

describe("a new message", () => {
  it("asks for someone to message, then opens the conversation with who was chosen", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const openDm = vi.spyOn(client, "openDm").mockResolvedValue({
      ...channel("", "group_dm"),
      id: "G_TRIO",
    });
    const onOpen = vi.fn();
    render(
      <ClientContext.Provider value={client}>
        <NewDmDialog onClose={() => {}} onOpen={onOpen} />
      </ClientContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "New message" });
    const to = within(dialog).getByLabelText("To");
    expect(to).toHaveFocus();
    // Who it is to, and the button, stay in sight; the people between them scroll.
    const people = dialog.querySelector(".dialog-scroll")!;
    expect(people).toContainElement(within(dialog).getByRole("checkbox", { name: /Alex Chen/ }));
    expect(people).not.toContainElement(to);
    expect(people).not.toContainElement(
      within(dialog).getByRole("button", { name: "Start conversation" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Start conversation" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "Choose at least one person to message.",
    );
    expect(to).toHaveFocus();

    await user.click(within(dialog).getByRole("checkbox", { name: /Priya Natarajan/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Alex Chen/ }));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(dialog).toHaveTextContent("2 of up to 8 chosen, plus you");
    // Backspace in the empty box takes back the last person chosen.
    await user.click(to);
    await user.keyboard("{Backspace}");
    expect(within(dialog).queryByRole("button", { name: "Remove Alex Chen" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Remove Priya Natarajan" })).toBeVisible();
    expect(await accessibilityProblems(dialog)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Start conversation" }));
    expect(openDm).toHaveBeenCalledWith(["U_PRIYA"]);
    expect(onOpen).toHaveBeenCalledWith("G_TRIO");
  });
});
