import { cleanup, render, screen } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ToastProvider } from "../src/components/Toast.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import { formatDay } from "../src/lib/format.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { held } from "./heldMessages.js";

/** The line between two days' messages says which day begins, to a screen reader too. */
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
const message = (n: number, createdAt: number): Message =>
  ({
    id: `M_${n}`,
    channelId: general.id,
    userId: sam.id,
    text: `Line ${n} of the log`,
    seq: n,
    createdAt,
    editedAt: null,
    threadRootId: null,
    broadcast: false,
    replyCount: 0,
    reactions: [],
    files: [],
    pinned: false,
    previews: [],
    actions: [],
  }) as unknown as Message;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a day divider", () => {
  it("is a separator named for the day it starts", async () => {
    const now = Date.now();
    const lastWeek = now - 7 * 86_400_000;
    const items = [message(1, lastWeek), message(2, now - 86_400_000), message(3, now)];
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      memberships: { [general.id]: 3 },
      ...held({ timelines: { [general.id]: { items, hasMore: false } } }),
      status: "online",
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    vi.spyOn(client.readMarks, "markRead").mockImplementation(() => {});
    const platform: Platform = {
      kind: "web",
      storage: { get: async () => null, set: async () => {} },
      notify: () => {},
    };
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <ToastProvider>
            <ConfirmProvider>
              <main aria-label="Conversation">
                <MessageTimeline
                  channelId={general.id}
                  onOpenThread={() => {}}
                  onChannelClick={() => {}}
                  onOpenProfile={() => {}}
                />
              </main>
            </ConfirmProvider>
          </ToastProvider>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    expect(screen.getByRole("separator", { name: formatDay(lastWeek) })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Yesterday" })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Today" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });
});
