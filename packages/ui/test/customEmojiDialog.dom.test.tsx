import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { CustomEmoji, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { CustomEmojiDialog } from "../src/components/CustomEmojiDialog.js";
import type { Platform } from "../src/platform.js";
import { spyOnEndpoint } from "./endpointSpy.js";

/** The Custom emoji window (J12): adding, the list, and removing with a question first. */
const person = (id: string, displayName: string, role: User["role"]): User => ({
  id,
  handle: id.toLowerCase(),
  displayName,
  role,
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
const emoji = (id: string, name: string, createdBy: string): CustomEmoji =>
  ({ id, name, createdBy, createdAt: 0 }) as CustomEmoji;

const clients: WorkspaceClient[] = [];
afterEach(() => {
  // Unmount before the globals go: vitest runs these hooks in reverse.
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function workspace(role: User["role"], adminsOnly = false) {
  const self = person("U_SAM", "Sam Rivera", role);
  const other = person("U_ALEX", "Alex Kim", "member");
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self,
    users: { [self.id]: self, [other.id]: other },
    status: "online",
    workspaceName: "Rocket Team",
    emojiAddingAdminsOnly: adminsOnly,
    customEmoji: {
      mine: emoji("E_MINE", "mine", self.id),
      shipit: emoji("E_SHIP", "shipit", other.id),
    },
  });
  vi.spyOn(client.emojiPictures, "peek").mockReturnValue("blob:emoji");
  vi.spyOn(client.emojiPictures, "load").mockResolvedValue("blob:emoji");
  return client;
}

function open(role: User["role"] = "member", adminsOnly = false) {
  const client = workspace(role, adminsOnly);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <ConfirmProvider>
          <CustomEmojiDialog onClose={() => {}} />
        </ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Custom emoji" });
  return { client, dialog, user: userEvent.setup() };
}

/** Chooses a file in the window's hidden file field, as the system's picker would. */
function choose(dialog: HTMLElement, file: File) {
  const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files: [file] } });
}

/** A picture the browser can open: jsdom draws none, so its size is stubbed. */
function pictures() {
  vi.stubGlobal("createImageBitmap", async () => ({ width: 64, height: 64, close() {} }));
  URL.createObjectURL ??= () => "";
  URL.revokeObjectURL ??= () => {};
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:chosen");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
}
const png = (name: string) => new File([new Uint8Array(8)], name, { type: "image/png" });

describe("removing a custom emoji (E1)", () => {
  it("asks first, naming what it does to messages, and says when it is done", async () => {
    const { client, dialog, user } = open("admin");
    const remove = spyOnEndpoint(client.api, endpoints.removeCustomEmoji).mockResolvedValue({
      ok: true,
    });

    await user.click(within(dialog).getByRole("button", { name: "Remove :shipit:" }));
    let question = await screen.findByRole("dialog", { name: "Remove :shipit:?" });
    expect(question).toHaveTextContent(
      "Messages and reactions that use it will show :shipit: as text. This can't be undone.",
    );
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(remove).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Remove :shipit:" }));
    question = await screen.findByRole("dialog", { name: "Remove :shipit:?" });
    await user.click(within(question).getByRole("button", { name: "Remove emoji" }));
    expect(remove).toHaveBeenCalledWith({ params: { id: "E_SHIP" } });
    await waitFor(() =>
      expect(within(dialog).getByRole("status")).toHaveTextContent(":shipit: was removed."),
    );
    expect(within(dialog).queryByText(":shipit:")).toBeNull();
  });
});

describe("the window for those who cannot add (E2)", () => {
  it("lists the workspace's emoji and keeps Remove on the ones they added", () => {
    const { dialog } = open("member", true);
    expect(within(dialog).queryByRole("button", { name: "Add emoji" })).toBeNull();
    expect(dialog).toHaveTextContent(
      "Only the workspace's owner and admins can add emoji here. You can still remove the ones you added.",
    );
    expect(within(dialog).getByRole("button", { name: "Remove :mine:" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Remove :shipit:" })).toBeNull();
  });
});

describe("adding a custom emoji", () => {
  it("ties a bad name's problem to the name, not the picture (E5)", async () => {
    pictures();
    const { dialog, user } = open();
    choose(dialog, png("Party.png"));
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveValue("party"));
    await user.clear(name);
    await user.type(name, "no spaces allowed");
    await user.click(within(dialog).getByRole("button", { name: "Add emoji" }));
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription(
      /A name has 1 to 32 lowercase letters, digits, dashes or underscores./,
    );
    expect(
      within(dialog).getByRole("button", { name: "Choose another picture" }),
    ).toHaveAccessibleDescription(/^PNG, GIF, WebP or JPEG\./);
  });

  it("says what was added and how to use it, and marks the new row (E7)", async () => {
    pictures();
    const { client, dialog, user } = open();
    spyOnEndpoint(client.api, endpoints.addCustomEmoji).mockImplementation(async ({ query }) => ({
      emoji: emoji("E_NEW", query!.name, "U_SAM"),
    }));
    choose(dialog, png("Party Parrot.png"));
    const name = within(dialog).getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveValue("party-parrot"));
    await user.click(within(dialog).getByRole("button", { name: "Add emoji" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("status")).toHaveTextContent(
        ":party-parrot: was added. Use it in any message or reaction.",
      ),
    );
    expect(within(dialog).getByRole("button", { name: "Choose a picture" })).toHaveFocus();
    const row = within(dialog).getByText(":party-parrot:").closest("li")!;
    expect(row).toHaveAttribute("data-just-added");
  });
});
