import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { held } from "./heldMessages.js";

/** A name is only heard on something with a role: the history and the preview are regions. */
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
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
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  memberIds: [sam.id],
};
const hello = {
  id: "M_1",
  channelId: general.id,
  userId: sam.id,
  text: "Morning all",
  seq: 1,
  createdAt: Date.now(),
  editedAt: null,
  threadRootId: null,
  broadcast: false,
  replyCount: 0,
  reactions: [],
  files: [],
  pinned: false,
  previews: [],
  actions: [],
} as unknown as Message;

function conversation() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: { [general.id]: general },
    memberships: { [general.id]: 1 },
    ...held({ timelines: { [general.id]: { items: [hello], hasMore: false } } }),
    status: "online",
  });
  vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
  vi.spyOn(client.readMarks, "markRead").mockImplementation(() => {});
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <main aria-label="Conversation">
          <MessageTimeline
            channelId={general.id}
            onOpenThread={() => {}}
            onChannelClick={() => {}}
            onOpenProfile={() => {}}
          />
          <Composer channelId={general.id} placeholder="Message #general" />
        </main>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("named parts of a conversation", () => {
  it("make the message history a region", async () => {
    conversation();
    const history = screen.getByRole("region", { name: "Message history" });
    expect(history).toHaveTextContent("Morning all");
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("make the formatted preview a region", async () => {
    conversation();
    const box = screen.getByRole("textbox", { name: "Message #general" });
    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.change(box, { target: { value: "*Shipping* today" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    const preview = screen.getByRole("region", { name: "Message preview" });
    expect(preview).toHaveTextContent("Shipping today");
    expect(await accessibilityProblems()).toEqual([]);
  });
});
