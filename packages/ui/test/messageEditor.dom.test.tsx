import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, FileMeta, ForwardReference, Message, User } from "@ownbase/protocol";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MessageEditor } from "../src/components/MessageEditor.js";
import { MessageItem } from "../src/components/MessageItem.js";
import { messageParts } from "../src/components/GifSlot.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

/**
 * Editing a message in place: what saving, cancelling and failing do to the
 * text being edited, and what happens when someone else edits it first.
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

const original: Message = {
  id: "M1",
  channelId: "C1",
  userId: sam.id,
  text: "Ship it on Friday",
  seq: 1,
  createdAt: 0,
  editedAt: null,
  threadRootId: null,
  replyCount: 0,
  lastReplyAt: null,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
} as unknown as Message;

const draftKey = "C1:edit:M1";

// The forwarded card comes with the parts only some messages carry, which the
// app fetches as a workspace opens. Fetched on first use here, it could arrive
// after the editor on a busy machine, and the card was not there yet.
beforeAll(() => messageParts.load());

/** The edit as kept between sessions. */
const kept = (client: WorkspaceClient) => {
  const value = client.state.drafts[draftKey];
  return value === undefined ? undefined : (JSON.parse(value) as { text: string; base: string });
};

function renderEditor(message = original) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
  const edit = spyOnEndpoint(client.api, endpoints.editMessage).mockImplementation(
    async ({ body: { text } }) => ({ message: { ...message, text } }),
  );
  const onClose = vi.fn();
  const view = render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <MessageEditor message={message} onClose={onClose} />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const rerender = (next: Message) =>
    view.rerender(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <MessageEditor message={next} onClose={onClose} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
  const box = screen.getByRole("textbox", { name: "Edit message" });
  return { client, edit, onClose, box, rerender };
}

describe("editing a message", () => {
  it("saves the trimmed text with Enter, closes, and forgets the draft", async () => {
    const user = userEvent.setup();
    const { client, edit, onClose, box } = renderEditor();
    expect(box).toHaveFocus();
    await user.clear(box);
    await user.type(box, "  Ship it on Monday  ");
    expect(kept(client)).toEqual({ text: "  Ship it on Monday  ", base: "Ship it on Friday" });
    await user.keyboard("{Enter}");
    // Saved over the words it started from, and only over those.
    expect(edit).toHaveBeenCalledWith({
      params: { id: "M1" },
      body: { text: "Ship it on Monday", expectedText: "Ship it on Friday" },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(client.state.drafts).not.toHaveProperty([draftKey]);
  });

  it("opens with the caret after the last word, so typing goes on from the end", async () => {
    const user = userEvent.setup();
    const { box } = renderEditor();
    expect(box).toHaveFocus();
    const end = "Ship it on Friday".length;
    expect([
      (box as HTMLTextAreaElement).selectionStart,
      (box as HTMLTextAreaElement).selectionEnd,
    ]).toEqual([end, end]);
    await user.keyboard(", or Monday");
    expect(box).toHaveValue("Ship it on Friday, or Monday");
  });

  it("throws the edit away on Cancel or Escape, and Escape goes no further", async () => {
    const user = userEvent.setup();
    const { client, edit, onClose, box } = renderEditor();
    await user.type(box, " and Monday");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(client.state.drafts).not.toHaveProperty([draftKey]);
    expect(edit).not.toHaveBeenCalled();

    const outer = vi.fn();
    document.addEventListener("keydown", outer);
    try {
      fireEvent.keyDown(box, { key: "Escape" });
    } finally {
      document.removeEventListener("keydown", outer);
    }
    expect(onClose).toHaveBeenCalledTimes(2);
    // A dialog around the message stays open.
    expect(outer).not.toHaveBeenCalled();
  });

  it("stays open with the text kept when saving fails, and saves on the next try", async () => {
    const user = userEvent.setup();
    const { client, edit, onClose, box } = renderEditor();
    edit.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.clear(box);
    await user.type(box, "Ship it on Monday{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save this edit. Your text is still here. Try again when you're back online.",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(box).toHaveValue("Ship it on Monday");
    expect(kept(client)?.text).toBe("Ship it on Monday");

    // A server that answered with a fault is not a connection to wait for.
    edit.mockRejectedValueOnce(new ApiError(500, "internal"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The workspace could not save this edit. Your text is still here. Try again in a moment.",
      ),
    );
    expect(box).toHaveValue("Ship it on Monday");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(edit).toHaveBeenCalledTimes(3);
  });

  it("says when the message is gone, and keeps the edit", async () => {
    const user = userEvent.setup();
    const { edit, onClose, box } = renderEditor();
    edit.mockRejectedValueOnce(new ApiError(404, "message_not_found"));
    await user.type(box, "!{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This message is no longer available. Your edit is still here.",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(box).toHaveValue("Ship it on Friday!");
  });

  it("does not save while an input method is choosing a character", async () => {
    const { edit, onClose, box } = renderEditor();
    fireEvent.change(box, { target: { value: "金曜日に出荷" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(edit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("a message changed by someone else while it is being edited", () => {
  it("says so, and Enter no longer saves over it without a choice", async () => {
    const user = userEvent.setup();
    const { edit, box, rerender } = renderEditor();
    await user.type(box, " (mine)");
    rerender({ ...original, text: "Ship it on Thursday" });

    expect(screen.getByRole("status")).toHaveTextContent(
      "This message changed while you were editing.",
    );
    // With the newer words in view, so the choice is not made blind.
    expect(screen.getByLabelText("Current message")).toHaveTextContent("Ship it on Thursday");
    await user.keyboard("{Enter}");
    expect(edit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save my version" })).toBeEnabled();
  });
});

describe("an edit the server refuses because the message changed first", () => {
  it("keeps the text, says nothing was overwritten, and stays open", async () => {
    const user = userEvent.setup();
    const { client, edit, onClose, box, rerender } = renderEditor();
    edit.mockRejectedValueOnce(new ApiError(409, "message_changed"));
    await user.type(box, " (mine){Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This message changed before your edit was saved. Nothing was overwritten, and your text is still here.",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(box).toHaveValue("Ship it on Friday (mine)");
    expect(kept(client)).toEqual({ text: "Ship it on Friday (mine)", base: "Ship it on Friday" });

    // The newer edit arrives, and the author chooses between the two.
    rerender({ ...original, text: "Ship it on Thursday" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "This message changed while you were editing.",
    );
    await user.click(screen.getByRole("button", { name: "Save my version" }));
    expect(edit).toHaveBeenLastCalledWith({
      params: { id: "M1" },
      body: { text: "Ship it on Friday (mine)", expectedText: "Ship it on Thursday" },
    });
  });

  it("is not a conflict when the change is this edit, saved though its answer was lost", async () => {
    const user = userEvent.setup();
    const { edit, onClose, box, rerender } = renderEditor();
    edit.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.clear(box);
    await user.type(box, "Ship it on Monday{Enter}");
    await screen.findByRole("alert");
    // It had gone through after all.
    rerender({ ...original, text: "Ship it on Monday" });
    expect(screen.queryByRole("status")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledOnce();
  });
});

describe("an edit picked up after a restart", () => {
  function reopen(value: string, message: Message) {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({ self: sam, users: { [sam.id]: sam }, status: "online" });
    client.setDraft(draftKey, value);
    const edit = spyOnEndpoint(client.api, endpoints.editMessage).mockImplementation(
      async ({ body: { text } }) => ({ message: { ...message, text } }),
    );
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <MessageEditor message={message} onClose={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    return { edit, box: screen.getByRole("textbox", { name: "Edit message" }) };
  }

  it("knows the message changed since it was started, though this window never saw the change", async () => {
    const user = userEvent.setup();
    const { edit, box } = reopen(
      JSON.stringify({ text: "Ship it on Friday (mine)", base: "Ship it on Friday" }),
      { ...original, text: "Ship it on Thursday" },
    );
    expect(box).toHaveValue("Ship it on Friday (mine)");
    expect(screen.getByRole("status")).toHaveTextContent(
      "This message changed while you were editing.",
    );
    await user.keyboard("{Enter}");
    expect(edit).not.toHaveBeenCalled();
  });
});

describe("a message with files, being edited", () => {
  const picture = {
    id: "F_PLAN",
    name: "plan.png",
    mime: "image/png",
    size: 4,
    width: 800,
    height: 600,
  } as FileMeta;
  const design: Channel = {
    id: "C_DESIGN",
    type: "public",
    name: "design",
    topic: "",
    description: "",
    creatorId: sam.id,
    archived: false,
    createdAt: 0,
  };
  const forwarded: ForwardReference = {
    id: "M0",
    channelId: design.id,
    userId: sam.id,
    text: "The mockups are final.",
    files: [],
    createdAt: 0,
    deleted: false,
    hidden: false,
  };

  it("keeps showing them under the editor, as the edit leaves them on the message", async () => {
    const user = userEvent.setup();
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [design.id]: design },
      status: "online",
    });
    // Still loading: the preview is drawn, its picture never comes.
    spyOnEndpoint(client.api, endpoints.file).mockReturnValue(new Promise(() => {}));
    render(
      <ToastProvider>
        <ConfirmProvider>
          <PlatformContext.Provider value={platform}>
            <ClientContext.Provider value={client}>
              <MessageItem
                message={
                  {
                    ...original,
                    text: "adad",
                    broadcast: false,
                    nonce: null,
                    actions: [],
                    files: [picture],
                    forwardedFrom: forwarded,
                  } as Message
                }
                compact={false}
              />
            </ClientContext.Provider>
          </PlatformContext.Provider>
        </ConfirmProvider>
      </ToastProvider>,
    );
    const row = screen.getByRole("article", { name: "Message from Sam Rivera" });
    await user.click(
      within(row).getByRole("button", { name: "Actions for message from Sam Rivera" }),
    );
    await user.click(
      within(screen.getByRole("menu", { name: "Actions for message from Sam Rivera" })).getByRole(
        "menuitem",
        { name: "Edit message" },
      ),
    );

    expect(await within(row).findByRole("textbox", { name: "Edit message" })).toHaveValue("adad");
    expect(within(row).getByRole("button", { name: "Open image plan.png" })).toBeVisible();
    expect(within(row).getByText("Forwarded from #design")).toBeVisible();
    expect(within(row).getByText("The mockups are final.")).toBeVisible();
  });
});
