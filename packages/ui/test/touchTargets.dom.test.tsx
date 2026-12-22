import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import { draftKey, WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { ClientContext, OpenMessageContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { ThreadPanel } from "../src/components/ThreadPanel.js";
import { startReply } from "../src/lib/replyTarget.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { held } from "./heldMessages.js";

/**
 * Small controls a finger uses often reach further than they show on a touch
 * screen (`.touch-target`, theme.css), and none is drawn under 24 px.
 */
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
};
const root: Message = {
  id: "M_ROOT",
  channelId: general.id,
  userId: sam.id,
  text: "Who is taking the release?",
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
};

function workspace() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: { [general.id]: general },
    memberships: { [general.id]: 7 },
    status: "online",
    ...held({
      threadPages: {
        [root.id]: {
          channelId: general.id,
          root,
          hasMoreOlder: false,
          hasMoreNewer: false,
          loading: false,
          loaded: true,
          error: null,
        },
      },
      threads: { [root.id]: [] },
    }),
  });
  vi.spyOn(client.history, "loadThread").mockResolvedValue(undefined);
  return client;
}

function show(client: WorkspaceClient, children: React.ReactNode) {
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <OpenMessageContext.Provider value={vi.fn()}>
          <main aria-label="Conversation">{children}</main>
        </OpenMessageContext.Provider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
}

const reachesFurther = (name: string) =>
  expect(screen.getByRole("button", { name })).toHaveClass("touch-target");

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("touch targets", () => {
  it("reach further for the composer's buttons", async () => {
    show(workspace(), <Composer channelId={general.id} placeholder="Message #general" />);
    const box = screen.getByRole("textbox", { name: "Message #general" });
    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.change(box, { target: { value: "Shipping today" } });
    fireEvent.drop(screen.getByRole("main"), {
      dataTransfer: { types: ["Files"], files: [new File(["hi"], "notes.txt")] },
    });
    const remove = await screen.findByRole("button", { name: "Remove notes.txt" });
    expect(remove).toHaveClass("touch-target", "size-6");
    for (const name of ["Add to message", "Insert emoji", "Send later", "Send message"])
      reachesFurther(name);
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("reach further for Cancel reply", async () => {
    const client = workspace();
    show(client, <Composer channelId={general.id} placeholder="Message #general" />);
    act(() => startReply(client, draftKey(general.id), root, true));
    reachesFurther("Cancel reply");
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("reach further for closing a thread", () => {
    show(
      workspace(),
      <ThreadPanel
        channelId={general.id}
        rootId={root.id}
        onClose={() => {}}
        onChannelClick={() => {}}
        onOpenProfile={() => {}}
      />,
    );
    reachesFurther("Close thread");
  });
});
