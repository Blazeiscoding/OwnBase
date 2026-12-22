import { act, render, screen } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { placeDeletedEdits } from "../src/components/DeletedEdit.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ToastProvider } from "../src/components/Toast.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { held } from "./heldMessages.js";

// The timeline calls this once per render, so it counts them.
vi.mock("../src/components/DeletedEdit.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/components/DeletedEdit.js")>();
  return { ...real, placeDeletedEdits: vi.fn(real.placeDeletedEdits) };
});

/**
 * Who is typing is drawn by a line of its own: someone starting or stopping,
 * or anyone's profile changing, redraws that line and not the 300 rows above.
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
const maya: User = { ...sam, id: "U_MAYA", handle: "maya", displayName: "Maya Chen" };
const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  memberIds: [sam.id, maya.id],
};
const message = (n: number): Message =>
  ({
    id: `M_${String(n).padStart(3, "0")}`,
    channelId: general.id,
    userId: sam.id,
    text: `Line ${n} of the log`,
    seq: n,
    createdAt: n,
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

afterEach(() => vi.restoreAllMocks());

describe("the typing line", () => {
  it("redraws without the timeline around it", () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: maya,
      users: { [sam.id]: sam, [maya.id]: maya },
      channels: { [general.id]: general },
      memberships: { [general.id]: 300 },
      ...held({
        timelines: {
          [general.id]: { items: Array.from({ length: 300 }, (_, i) => message(i + 1)) },
        },
      }),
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
              <MessageTimeline
                channelId={general.id}
                onOpenThread={() => {}}
                onChannelClick={() => {}}
                onOpenProfile={() => {}}
              />
            </ConfirmProvider>
          </ToastProvider>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    /** What the line under the newest message says. */
    const line = () => screen.queryByText(/ typing…$/)?.textContent;
    const renders = vi.mocked(placeDeletedEdits);
    renders.mockClear();

    // Sam starts typing, says so again, Maya's own typing is not shown,
    // Sam renames, and Sam stops.
    const typing = (byUser: Record<string, number>) =>
      act(() => client.store.setState((s) => ({ typing: { ...s.typing, [general.id]: byUser } })));
    typing({ [sam.id]: 1 });
    expect(line()).toBe("Sam Rivera is typing…");
    typing({ [sam.id]: 2 });
    typing({ [sam.id]: 2, [maya.id]: 2 });
    act(() =>
      client.store.setState((s) => ({
        users: { ...s.users, [sam.id]: { ...sam, displayName: "Sam R." } },
      })),
    );
    expect(line()).toBe("Sam R. is typing…");
    typing({});
    expect(line()).toBeUndefined();

    expect(renders).toHaveBeenCalledTimes(0);
  });
});
