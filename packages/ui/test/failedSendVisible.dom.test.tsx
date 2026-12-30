import { act, render, screen } from "@testing-library/react";
import { MISSING_ATTACHMENTS, WorkspaceClient, type PendingMessage } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientContext, OpenMessageContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ThreadPanel } from "../src/components/ThreadPanel.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { FAILURE_ALERT_MS } from "../src/components/PendingStatus.js";
import { accessibilityProblems } from "./accessibility.js";
import { held } from "./heldMessages.js";

/**
 * A message still on its way is faded, but the line under it saying why it
 * has not gone stays at full strength, and a send that fails is said aloud
 * once, while one waiting for the connection stays quiet.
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
const root = {
  id: "M_ROOT",
  channelId: general.id,
  userId: sam.id,
  text: "Lunch plans",
  seq: 1,
  createdAt: 1,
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

const pending = (nonce: string, text: string, extra: Partial<PendingMessage> = {}) =>
  ({
    nonce,
    channelId: general.id,
    threadRootId: null,
    text,
    userId: sam.id,
    createdAt: 2,
    attachments: [],
    failed: false,
    failureReason: null,
    uploadProgress: null,
    ...extra,
  }) as PendingMessage;

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setUp(sends: PendingMessage[], status: "online" | "reconnecting" = "online") {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: { [general.id]: general },
    memberships: { [general.id]: 1 },
    status,
    pending: sends,
    ...held({
      timelines: { [general.id]: { items: [root] } },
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
  vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
  vi.spyOn(client.history, "loadThread").mockResolvedValue(undefined);
  vi.spyOn(client.readMarks, "markRead").mockImplementation(() => {});
  render(
    <PlatformContext.Provider value={platform}>
      <ToastProvider>
        <ConfirmProvider>
          <ClientContext.Provider value={client}>
            <OpenMessageContext.Provider value={vi.fn()}>
              <main>
                <MessageTimeline
                  channelId={general.id}
                  onOpenThread={() => {}}
                  onChannelClick={() => {}}
                  onOpenProfile={() => {}}
                />
                <ThreadPanel
                  channelId={general.id}
                  rootId={root.id}
                  onClose={() => {}}
                  onChannelClick={() => {}}
                  onOpenProfile={() => {}}
                />
              </main>
            </OpenMessageContext.Provider>
          </ClientContext.Provider>
        </ConfirmProvider>
      </ToastProvider>
    </PlatformContext.Provider>,
  );
  return client;
}

/**
 * Whether something between `el` and the page fades it: `opacity-60` itself,
 * or a parent that fades every child but the status line.
 */
function faded(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node.classList.contains("opacity-60")) return true;
    const fadesChildren = node.parentElement?.className.includes(":opacity-60") ?? false;
    if (fadesChildren && !node.hasAttribute("data-pending-status")) return true;
  }
  return false;
}

describe("a message that has not gone", () => {
  it("fades its words but not the line saying it was not sent", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setUp([
      pending("a1", "See you at noon", { failed: true, failureReason: "Not sent." }),
      pending("b2", "I'll bring cake", {
        threadRootId: root.id,
        failed: true,
        failureReason: "Not sent.",
      }),
    ]);
    for (const words of ["See you at noon", "I'll bring cake"])
      expect(faded(screen.getByText(words))).toBe(true);
    const reasons = screen.getAllByText("Not sent.");
    expect(reasons).toHaveLength(2);
    for (const reason of reasons) expect(faded(reason)).toBe(false);
    for (const button of screen.getAllByRole("button", { name: /^(Retry|Discard)$/ }))
      expect(faded(button)).toBe(false);

    // Said aloud once it has held, not the moment it shows.
    expect(screen.queryAllByRole("alert")).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(FAILURE_ALERT_MS);
    });
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Not sent.",
      "Not sent.",
    ]);
    vi.useRealTimers();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("is not said aloud when it fails and goes again at once", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const client = setUp([
      pending("a1", "Back soon", { failed: true, failureReason: "Not sent." }),
    ]);
    act(() => {
      vi.advanceTimersByTime(FAILURE_ALERT_MS / 2);
    });
    act(() => {
      client.store.setState((s) => ({
        pending: s.pending.map((p) => ({ ...p, failed: false, failureReason: null })),
      }));
    });
    act(() => {
      vi.advanceTimersByTime(FAILURE_ALERT_MS);
    });
    expect(screen.getByText("Sending…")).toBeTruthy();
    expect(screen.queryAllByRole("alert")).toEqual([]);
  });

  it("waits for the connection quietly, at full strength", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setUp(
      [pending("a1", "On my way", { failed: true, failureReason: "Not sent." })],
      "reconnecting",
    );
    act(() => {
      vi.advanceTimersByTime(FAILURE_ALERT_MS * 2);
    });
    const waiting = screen.getByText(/Waiting for the connection/);
    expect(faded(waiting)).toBe(false);
    expect(faded(screen.getByText("On my way"))).toBe(true);
    expect(screen.queryAllByRole("alert")).toEqual([]);
    vi.useRealTimers();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("does not say it waits for the connection when its files are gone", () => {
    setUp(
      [pending("a1", "The plan", { failed: true, failureReason: MISSING_ATTACHMENTS })],
      "reconnecting",
    );
    expect(screen.queryByText(/Waiting for the connection/)).toBeNull();
    expect(screen.getByText(MISSING_ATTACHMENTS)).toBeTruthy();
  });
});
