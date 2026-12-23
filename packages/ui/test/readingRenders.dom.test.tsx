import { useEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ClientContext,
  PlatformContext,
  useClient,
  useSettledWorkspace,
  useWorkspace,
} from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { held } from "./heldMessages.js";

/** Reading along as messages come in: what each one draws, and what it does not. */

/** Renders of the timeline, counted by a hook only it calls. */
const timeline = vi.hoisted(() => ({ renders: 0 }));
vi.mock("../src/lib/pendingSends.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/pendingSends.js")>();
  return {
    ...real,
    usePendingNonces: (channelId: string, threadRootId: string | null) => {
      timeline.renders++;
      return real.usePendingNonces(channelId, threadRootId);
    },
  };
});

// React draws as it does in the app, in its own time, rather than when a test asks.
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let before: boolean | undefined;
beforeEach(() => {
  before = env.IS_REACT_ACT_ENVIRONMENT;
});
afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = before;
});

it("draws no unread badge for a message the open conversation reads as it arrives", async () => {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ memberships: { C1: 0, C2: 0 } });
  const drawn: string[] = [];
  /** Marks C1 read once a message in it is on screen, as the timeline does. */
  function Timeline() {
    const { store } = useClient();
    const seq = useWorkspace((s) => s.channelLastSeq.C1 ?? 0);
    useEffect(() => {
      store.setState((s) => ({ memberships: { ...s.memberships, C1: seq } }));
    }, [store, seq]);
    return <p>read to {seq}</p>;
  }
  function Unread() {
    const ids = useSettledWorkspace((s) =>
      Object.keys(s.memberships)
        .filter((id) => (s.channelLastSeq[id] ?? 0) > s.memberships[id]!)
        .join(),
    );
    drawn.push(ids);
    return <p>unread: {ids}</p>;
  }
  render(
    <ClientContext.Provider value={client}>
      <Unread />
      <Timeline />
    </ClientContext.Provider>,
  );
  env.IS_REACT_ACT_ENVIRONMENT = false;
  drawn.length = 0;
  client.store.setState({ channelLastSeq: { C1: 1 } });
  await waitFor(() => expect(client.store.getState().memberships.C1).toBe(1));
  client.store.setState((s) => ({ channelLastSeq: { ...s.channelLastSeq, C2: 1 } }));
  await screen.findByText("unread: C2");
  expect(drawn).toEqual(["C2"]);
});

it("does not draw the timeline again to read on, and still moves the New line for unread", () => {
  const sam = { id: "U_SAM", handle: "sam", displayName: "Sam Rivera", role: "member" } as User;
  const maya = { ...sam, id: "U_MAYA", handle: "maya", displayName: "Maya Chen" };
  const general = {
    id: "C1",
    type: "public",
    name: "general",
    topic: "",
    memberIds: [sam.id, maya.id],
  } as unknown as Channel;
  const message = (n: number) =>
    ({
      id: `M_${n}`,
      channelId: general.id,
      userId: maya.id,
      text: `Line ${n}`,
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
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam, [maya.id]: maya },
    channels: { [general.id]: general },
    memberships: { [general.id]: 3 },
    ...held({ timelines: { [general.id]: { items: [1, 2, 3, 4].map(message) } } }),
  });
  vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
  };
  render(
    <PlatformContext.Provider value={platform}>
      <ToastProvider>
        <ConfirmProvider>
          <ClientContext.Provider value={client}>
            <MessageTimeline
              channelId={general.id}
              onOpenThread={() => {}}
              onChannelClick={() => {}}
              onOpenProfile={() => {}}
            />
          </ClientContext.Provider>
        </ConfirmProvider>
      </ToastProvider>
    </PlatformContext.Provider>,
  );
  const line = () => screen.getByRole("separator", { name: "New messages" });
  const read = (seq: number) =>
    act(() => client.store.setState({ memberships: { [general.id]: seq } }));
  expect(line().parentElement).toHaveAttribute("data-mid", "M_4");
  timeline.renders = 0;
  read(4);
  expect(timeline.renders).toBe(0);
  read(1);
  expect(line().parentElement).toHaveAttribute("data-mid", "M_2");
});
