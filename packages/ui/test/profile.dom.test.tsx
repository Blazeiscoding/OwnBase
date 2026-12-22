import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext } from "../src/context.js";
import { ProfileDialog, ProfileForm } from "../src/components/ProfileDialog.js";
import { ToastProvider } from "../src/components/Toast.js";
import { statusEnd, statusUntil } from "../src/lib/status.js";
import { accessibilityProblems } from "./accessibility.js";
import { spyOnEndpoint } from "./endpointSpy.js";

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

const sam = person("U_SAM", "sam", "Sam Rivera");
const priya = person("U_PRIYA", "priya", "Priya Natarajan");

const dm: Channel = {
  id: "D_PRIYA",
  type: "dm",
  name: "",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  memberIds: [sam.id, priya.id],
};

/** A workspace client that never connects, holding Sam and Priya. */
function workspace() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [priya.id]: priya },
    status: "online",
  });
  return client;
}

describe("someone else's profile", () => {
  it("says a conversation did not open, and opens it on the next press", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const openDm = vi
      .spyOn(client, "openDm")
      .mockResolvedValueOnce(new ApiError(0, "network_error"))
      .mockResolvedValueOnce(dm);
    const onOpenDm = vi.fn();
    render(
      <ClientContext.Provider value={client}>
        <ProfileDialog userId={priya.id} onClose={() => {}} onOpenDm={onOpenDm} />
      </ClientContext.Provider>,
    );
    const message = screen.getByRole("button", { name: "Message Priya Natarajan" });
    await user.click(message);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not open a conversation with Priya Natarajan. Check your connection and try again.",
    );
    expect(onOpenDm).not.toHaveBeenCalled();
    expect(message).toHaveFocus();
    expect(await accessibilityProblems(screen.getByRole("dialog", { name: "Profile" }))).toEqual(
      [],
    );

    await user.click(message);
    expect(openDm).toHaveBeenCalledTimes(2);
    expect(onOpenDm).toHaveBeenCalledWith(dm.id);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  /** A press on Message whose conversation opens only when the test says. */
  function slowDm(client: WorkspaceClient) {
    let open = () => {};
    vi.spyOn(client, "openDm").mockImplementation(
      () => new Promise<Channel>((resolve) => (open = () => resolve(dm))),
    );
    return () => open();
  }

  it("opens nothing once the card is closed, however late the conversation arrives (Q11)", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const arrive = slowDm(client);
    const onOpenDm = vi.fn();
    const view = render(
      <ClientContext.Provider value={client}>
        <ProfileDialog userId={priya.id} onClose={() => {}} onOpenDm={onOpenDm} />
      </ClientContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: "Message Priya Natarajan" }));

    // Closed, and the reader has gone somewhere else.
    view.unmount();
    arrive();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onOpenDm).not.toHaveBeenCalled();
  });
});

describe("editing your own profile", () => {
  it("keeps what was typed when saving fails, and says so once it saves", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ user: { ...sam, statusText: "Heads down" } });
    render(
      <ClientContext.Provider value={client}>
        <ToastProvider>
          <ProfileForm />
        </ToastProvider>
      </ClientContext.Provider>,
    );
    const form = screen.getByRole("form", { name: "Your profile" });
    const name = screen.getByRole("textbox", { name: "Display name" });
    const status = screen.getByRole("textbox", { name: "Status text" });
    await user.clear(name);
    await user.type(name, "Sam R.");
    await user.type(status, "Heads down");
    await user.click(screen.getByRole("button", { name: "Save profile" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your profile was not saved. Check your connection and try again.",
    );
    expect(screen.queryByText("Profile saved.")).toBeNull();
    expect(name).toHaveValue("Sam R.");
    expect(status).toHaveValue("Heads down");

    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(updateMe).toHaveBeenLastCalledWith({
      body: {
        displayName: "Sam R.",
        statusEmoji: "",
        statusText: "Heads down",
        statusExpiresAt: null,
        pronouns: "",
        about: "",
        title: "",
      },
    });
    // Said in a notice over the window, not in a line that moves the form.
    expect(await screen.findByText("Profile saved.")).toBeInTheDocument();
    expect(form).not.toHaveTextContent("Profile saved.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(status).toHaveValue("Heads down");
  });

  it("explains a refused profile and limits each field to what the server accepts", async () => {
    const user = userEvent.setup();
    const client = workspace();
    spyOnEndpoint(client.api, endpoints.updateMe).mockRejectedValueOnce(
      new ApiError(400, "invalid_request"),
    );
    render(
      <ClientContext.Provider value={client}>
        <ProfileForm />
      </ClientContext.Provider>,
    );
    expect(screen.getByRole("textbox", { name: "Display name" })).toHaveAttribute(
      "maxlength",
      "80",
    );
    expect(screen.getByRole("textbox", { name: "Status text" })).toHaveAttribute(
      "maxlength",
      "120",
    );
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "a display name and a title can be up to 80 characters, a status 120, pronouns 40 and About 500.",
    );
  });
});

describe("a status's emoji", () => {
  it("is one emoji, chosen from the picker rather than typed", async () => {
    const user = userEvent.setup();
    const client = workspace();
    client.store.setState({ self: { ...sam, statusEmoji: "💬", statusText: "In a meeting" } });
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({ user: { ...sam, ...body } as User }),
    );
    render(
      <ClientContext.Provider value={client}>
        <ProfileForm />
      </ClientContext.Provider>,
    );
    expect(screen.queryByRole("textbox", { name: /emoji/i })).toBeNull();
    const button = screen.getByRole("button", { name: "Change status emoji, 💬" });
    await user.click(button);
    const search = await screen.findByRole("combobox", { name: "Search emoji" });
    expect(screen.getByRole("dialog", { name: "Choose a status emoji" })).toBeInTheDocument();
    await user.type(search, "party{Enter}");

    // The pick takes the old one's place, and the picker goes, back to the button.
    expect(screen.queryByRole("dialog", { name: "Choose a status emoji" })).toBeNull();
    expect(button).toHaveAccessibleName("Change status emoji, 🎉");
    expect(button).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(updateMe).toHaveBeenLastCalledWith({
      body: expect.objectContaining({ statusEmoji: "🎉", statusText: "In a meeting" }),
    });
  });
});

describe("a status that clears itself", () => {
  it("says on someone's card when their status ends", () => {
    const client = workspace();
    const ends = Date.now() + 30 * 60_000;
    client.store.setState({
      users: {
        [sam.id]: sam,
        [priya.id]: {
          ...priya,
          statusEmoji: "💬",
          statusText: "In a meeting",
          statusExpiresAt: ends,
        },
      },
    });
    const { rerender } = render(
      <ClientContext.Provider value={client}>
        <ProfileDialog userId={priya.id} onClose={() => {}} onOpenDm={() => {}} />
      </ClientContext.Provider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Profile" });
    expect(dialog).toHaveTextContent(`In a meeting · ${statusUntil(ends)}`);

    // Cleared by the server at its time, it goes from the card with its end.
    client.store.setState({ users: { [sam.id]: sam, [priya.id]: priya } });
    rerender(
      <ClientContext.Provider value={client}>
        <ProfileDialog userId={priya.id} onClose={() => {}} onOpenDm={() => {}} />
      </ClientContext.Provider>,
    );
    expect(dialog).not.toHaveTextContent("In a meeting");
    expect(dialog).not.toHaveTextContent("until");
  });

  const saving = (client: WorkspaceClient) =>
    spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(async ({ body }) => ({
      user: { ...sam, ...body } as User,
    }));

  it("takes a preset's usual end, which Clear after can change", async () => {
    const user = userEvent.setup();
    const client = workspace();
    const updateMe = saving(client);
    render(
      <ClientContext.Provider value={client}>
        <ProfileForm />
      </ClientContext.Provider>,
    );
    // Nothing to clear before there is a status.
    expect(screen.queryByRole("combobox", { name: "Clear after" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Out for lunch/ }));
    const clearAfter = screen.getByRole("combobox", { name: "Clear after" });
    expect(clearAfter).toHaveValue("1h");
    expect(await accessibilityProblems()).toEqual([]);

    await user.selectOptions(clearAfter, "Today");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(updateMe).toHaveBeenLastCalledWith({
      body: expect.objectContaining({
        statusText: "Out for lunch",
        statusExpiresAt: statusEnd("today"),
      }),
    });

    await user.selectOptions(screen.getByRole("combobox", { name: "Clear after" }), "Don't clear");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(updateMe).toHaveBeenLastCalledWith({
      body: expect.objectContaining({ statusText: "Out for lunch", statusExpiresAt: null }),
    });
  });
});

describe("pronouns, a title, About and a phone number (K27)", () => {
  const described = {
    ...priya,
    pronouns: "she/her",
    title: "Product designer",
    about: "Designs the *calls* screen. Ask about <https://example.com|the kit>.",
  };

  function card(self: User = sam, them: User = described) {
    const client = workspace();
    client.store.setState({ self, users: { [self.id]: self, [them.id]: them } });
    const phone = spyOnEndpoint(client.api, endpoints.phone).mockResolvedValue({
      phone: "+44 20 7946 0123",
    });
    render(
      <ClientContext.Provider value={client}>
        <ProfileDialog userId={them.id} onClose={() => {}} onOpenDm={() => {}} />
      </ClientContext.Provider>,
    );
    return { client, phone, dialog: screen.getByRole("dialog", { name: "Profile" }) };
  }

  it("shows pronouns beside the name, the title under it, About and the phone number", async () => {
    const { dialog, phone } = card();
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("Priya Natarajan(she/her)");
    const title = screen.getByText("Product designer");
    // Under the name, before the handle.
    expect(heading.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      title.compareDocumentPosition(screen.getByText("@priya")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const about = screen.getByRole("region", { name: "About" });
    expect(about).toHaveTextContent("Designs the calls screen. Ask about the kit.");
    expect(about.querySelector("strong")).toHaveTextContent("calls");
    expect(screen.getByRole("link", { name: "the kit" })).toHaveAttribute(
      "href",
      "https://example.com",
    );
    const call = await screen.findByRole("link", { name: "+44 20 7946 0123" });
    expect(call).toHaveAttribute("href", "tel:+442079460123");
    expect(phone).toHaveBeenCalledWith({ params: { id: priya.id } });
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("never asks for a phone number for a guest", async () => {
    const guest = { ...sam, role: "guest" as const };
    const { phone } = card(guest);
    await screen.findByText("Product designer");
    expect(phone).not.toHaveBeenCalled();
    expect(screen.queryByText(/7946/)).toBeNull();
  });

  function form(over: Partial<User> = {}, extra = { phone: "", titleFromProvider: false }) {
    const client = workspace();
    const self = { ...sam, ...over };
    client.store.setState({ self, users: { [self.id]: self } });
    const myProfile = spyOnEndpoint(client.api, endpoints.myProfile).mockResolvedValue(extra);
    const updateMe = spyOnEndpoint(client.api, endpoints.updateMe).mockImplementation(
      async ({ body }) => ({ user: { ...self, ...body } as User }),
    );
    render(
      <ClientContext.Provider value={client}>
        <ToastProvider>
          <ProfileForm />
        </ToastProvider>
      </ClientContext.Provider>,
    );
    return { client, myProfile, updateMe };
  }

  it("shows the title the organisation set, which a member cannot change", async () => {
    const user = userEvent.setup();
    const { updateMe } = form(
      { title: "Product designer" },
      { phone: "", titleFromProvider: true },
    );
    const title = screen.getByRole("textbox", { name: "Title" });
    await screen.findByText("Your organisation sets your title. Ask an admin to change it.");
    expect(title).toHaveAttribute("readonly");
    expect(title).toHaveValue("Product designer");
    expect(title).toHaveAccessibleDescription(
      "Your organisation sets your title. Ask an admin to change it.",
    );
    await user.type(screen.getByRole("textbox", { name: "Pronouns" }), "she/her");
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    expect(updateMe.mock.lastCall![0].body).not.toHaveProperty("title");
  });
});
