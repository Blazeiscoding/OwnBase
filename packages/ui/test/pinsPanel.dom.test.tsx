import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { endpoints } from "@ownbase/protocol";
import type { Channel, Message, User } from "@ownbase/protocol";
import { describe, expect, it } from "vitest";
import { PinsPanel } from "../src/components/MessageListPanel.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { ToastProvider } from "../src/components/Toast.js";
import { ApiError } from "@ownbase/client-core";
import { spyOnEndpoint } from "./endpointSpy.js";

/**
 * The Pinned panel holds its own copy of a conversation's pinned messages. A
 * pinned message older than the history loaded is in nothing else the panel
 * can watch, so it asks again whenever that conversation changes (Q08).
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
const other: Channel = { ...design, id: "C_OTHER", name: "other" };

const pinned = (id: string, text: string, seq: number): Message =>
  ({
    id,
    channelId: design.id,
    userId: sam.id,
    text,
    seq,
    createdAt: Date.UTC(2026, 8, 20, 10, 0),
    editedAt: null,
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    reactions: [],
    files: [],
    pinned: true,
    previews: [],
  }) as unknown as Message;

type Page = { messages: Message[]; nextCursor: string | null };

/** The panel on #design, with none of that conversation's history loaded. */
function renderPins(listPins: (cursor?: string) => Promise<Page>, self: User = sam) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self,
    workspaceId: "W1",
    users: { [sam.id]: sam },
    channels: { [design.id]: design, [other.id]: other },
    memberships: { [design.id]: 0, [other.id]: 0 },
    status: "online",
  });
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
  };
  const spy = spyOnEndpoint(client.api, endpoints.listPins).mockImplementation(
    async ({ query: { cursor } }) => {
      const page = await listPins(cursor);
      return { ...page, total: page.messages.length };
    },
  );
  render(
    <ToastProvider>
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <PinsPanel channelId={design.id} onClose={() => {}} onJump={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>
    </ToastProvider>,
  );
  return { client, spy, panel: screen.getByRole("complementary", { name: "Pinned" }) };
}

describe("the Pinned panel", () => {
  it("drops a pinned message deleted outside the history it has loaded", async () => {
    let answer = [pinned("M_GONE", "Old pinned notes", 3), pinned("M_KEPT", "House rules", 2)];
    const { client, spy, panel } = renderPins(async () => ({ messages: answer, nextCursor: null }));
    await within(panel).findByText("Old pinned notes");
    expect(spy).toHaveBeenCalledTimes(1);

    // Another conversation changing is nothing to this panel.
    act(() => client.store.setState({ changedContent: { [other.id]: 9 } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(spy).toHaveBeenCalledTimes(1);

    answer = [pinned("M_KEPT", "House rules", 2)];
    act(() => client.store.setState({ changedContent: { [other.id]: 9, [design.id]: 10 } }));
    await waitFor(() => expect(within(panel).queryByText("Old pinned notes")).toBeNull());
    expect(within(panel).getByText("House rules")).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("unpins a message at once, with Undo", async () => {
    const user = userEvent.setup();
    const { client, panel } = renderPins(async () => ({
      messages: [pinned("M1", "House rules", 2), pinned("M2", "Release dates", 3)],
      nextCursor: null,
    }));
    const pin = spyOnEndpoint(client.api, endpoints.pinMessage).mockResolvedValue(
      undefined as never,
    );
    const unpin = spyOnEndpoint(client.api, endpoints.unpinMessage).mockResolvedValue(
      undefined as never,
    );
    const row = (await within(panel).findByText("House rules")).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Unpin from channel" }));
    expect(within(panel).queryByText("House rules")).toBeNull();
    expect(within(panel).getByText("Release dates")).toBeTruthy();
    await waitFor(() => expect(unpin).toHaveBeenCalledWith({ params: { id: "M1" } }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await within(panel).findByText("House rules");
    await waitFor(() => expect(pin).toHaveBeenCalledWith({ params: { id: "M1" } }));
  });

  it("puts a message back when unpinning it is refused", async () => {
    const user = userEvent.setup();
    const { client, panel } = renderPins(async () => ({
      messages: [pinned("M1", "House rules", 2)],
      nextCursor: null,
    }));
    spyOnEndpoint(client.api, endpoints.unpinMessage).mockRejectedValue(
      new ApiError(403, "guest_restricted"),
    );
    const row = (await within(panel).findByText("House rules")).closest("li")!;
    await user.click(within(row).getByRole("button", { name: "Unpin from channel" }));
    expect(await screen.findByText("Could not unpin that message.")).toBeTruthy();
    expect(within(panel).getByText("House rules")).toBeTruthy();
  });

  it("offers a guest no Unpin", async () => {
    const { panel } = renderPins(
      async () => ({ messages: [pinned("M1", "House rules", 2)], nextCursor: null }),
      { ...sam, role: "guest" },
    );
    await within(panel).findByText("House rules");
    expect(within(panel).queryByRole("button", { name: "Unpin from channel" })).toBeNull();
  });
});
