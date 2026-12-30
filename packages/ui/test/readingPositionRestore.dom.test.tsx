import { createRoot } from "react-dom/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ToastProvider } from "../src/components/Toast.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import { rememberedReadingPosition, writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { held } from "./heldMessages.js";

/**
 * Back, Forward and a reload return to where a conversation was being read.
 * A conversation this client already holds can answer its history request
 * before React renders again, so that request's loading state ends where it
 * began and that render commits nothing: the place must still be put back.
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
const message = (n: number): Message =>
  ({
    id: `M_${n}`,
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
const SERVER = "http://127.0.0.1:9";

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
const timeline = (client: WorkspaceClient, channelId: string, highlightMessageId?: string) => (
  <PlatformContext.Provider value={platform}>
    <ClientContext.Provider value={client}>
      <ToastProvider>
        <ConfirmProvider>
          <MessageTimeline
            channelId={channelId}
            highlightMessageId={highlightMessageId}
            onOpenThread={() => {}}
            onChannelClick={() => {}}
            onOpenProfile={() => {}}
          />
        </ConfirmProvider>
      </ToastProvider>
    </ClientContext.Provider>
  </PlatformContext.Provider>
);
/** This history entry was being read at row 8, which sat 15 pixels above the top of the view. */
function readingRow8() {
  writeRoute(SERVER, { channelId: general.id, threadRootId: null }, "replace");
  window.history.replaceState(
    {
      ownbase: { ...window.history.state.ownbase, scroll: { messageId: "M_8", offset: -15 } },
    },
    "",
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("returning to where a conversation was being read", () => {
  it("puts the reader back even when the history request answers before React renders", async () => {
    const client = new WorkspaceClient(SERVER, "test-token-not-a-credential");
    const items = Array.from({ length: 20 }, (_, i) => message(i + 1));
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      memberships: { [general.id]: 20 },
      ...held({ timelines: { [general.id]: { items } } }),
      status: "online",
    });
    // Already held here: the request answers at once, and its frame comes at once too.
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((step) => {
      queueMicrotask(() => step(0));
      return 0;
    });
    readingRow8();
    // Rows 50 pixels apart; where the view is put is what is asked of it.
    const set: number[] = [];
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const n = Number(this.dataset.mid?.slice(2) ?? 0);
      return n * 50;
    });
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
      this: Element,
      value: number,
    ) {
      if (this.getAttribute("aria-label") === "Message history") set.push(value);
    });

    // Rendered as a browser renders, not inside act(), which would render
    // each state before the request could answer.
    const actEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    onTestFinished(() => {
      root.unmount();
      host.remove();
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
        actEnvironment;
    });
    root.render(timeline(client, general.id));
    await waitFor(() => expect(client.history.loadTimeline).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByText("Line 8 of the log")).toBeTruthy();
    // Row 8 starts 400 pixels down and sat 15 above the top of the view.
    expect(set).toContain(415);
  });

  it("comes back to the message being read when a fresh snapshot replaces the history", () => {
    const client = new WorkspaceClient(SERVER, "test-token-not-a-credential");
    const items = Array.from({ length: 20 }, (_, i) => message(i + 1));
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      memberships: { [general.id]: 20 },
      ...held({ timelines: { [general.id]: { items } } }),
      status: "online",
    });
    const load = vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    writeRoute(SERVER, { channelId: general.id, threadRootId: null }, "replace");
    const { unmount } = render(timeline(client, general.id));
    // Scrolled up to row 8 since.
    readingRow8();
    load.mockClear();
    act(() => {
      client.store.setState(held({}));
      client.history.reopen!();
    });
    expect(load.mock.calls).toEqual([
      [general.id, { older: false, around: "M_8", unreadAfter: 20 }],
    ]);
    unmount();
    expect(client.history.reopen).toBeNull();
  });

  it("notes the place at the end of a window that does not reach the newest", async () => {
    const client = new WorkspaceClient(SERVER, "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      memberships: { [general.id]: 20 },
      ...held({ timelines: { [general.id]: { items: [message(1)], hasMoreNewer: true } } }),
      status: "online",
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    vi.spyOn(client.history, "loadNewer").mockResolvedValue(undefined);
    writeRoute(SERVER, { channelId: general.id, threadRootId: null }, "replace");
    // Every row reaches into the view: jsdom lays nothing out.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(50);
    render(timeline(client, general.id));
    fireEvent.scroll(screen.getByRole("region", { name: "Message history" }));
    await waitFor(() =>
      expect(rememberedReadingPosition(SERVER, general.id)).toMatchObject({ messageId: "M_1" }),
    );
  });
});

describe("jumping to a message", () => {
  // jsdom does not scroll, and has no scrollIntoView to spy on.
  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = () => {};
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });

  it("goes to the message, not to the place Back was still waiting to put back", () => {
    const client = new WorkspaceClient(SERVER, "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      status: "online",
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    readingRow8();
    // Everything that moves the view, in order.
    const moves: string[] = [];
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element) {
      if (this.getAttribute("aria-label") === "Message history") moves.push("scrolled");
    });
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      moves.push(`jumped to ${this.dataset.mid}`);
    };

    const { rerender } = render(timeline(client, general.id));
    // The rows and the link arrive together, before the place was put back.
    const items = Array.from({ length: 20 }, (_, i) => message(i + 1));
    act(() => {
      client.store.setState(held({ timelines: { [general.id]: { items } } }));
      rerender(timeline(client, general.id, "M_18"));
    });
    expect(moves.at(-1)).toBe("jumped to M_18");
  });

  it("loads newer messages at the bottom of a conversation opened before the jump settled", () => {
    const client = new WorkspaceClient(SERVER, "test-token-not-a-credential");
    const design: Channel = { ...general, id: "C_DESIGN", name: "design" };
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general, [design.id]: design },
      memberships: { [general.id]: 20, [design.id]: 20 },
      ...held({
        timelines: {
          [general.id]: { items: [message(1), message(2)] },
          [design.id]: { items: [{ ...message(3), channelId: design.id }], hasMoreNewer: true },
        },
      }),
      status: "online",
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    const loadNewer = vi.spyOn(client.history, "loadNewer").mockResolvedValue(undefined);

    const { rerender } = render(timeline(client, general.id, "M_1"));
    rerender(timeline(client, design.id));
    // Nothing has a height here, so any scroll down is a scroll to the bottom.
    const view = screen.getByRole("region", { name: "Message history" });
    view.scrollTop = 100;
    fireEvent.scroll(view);
    expect(loadNewer).toHaveBeenCalledWith(design.id);
  });
});
