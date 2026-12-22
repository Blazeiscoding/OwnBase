import { act, render } from "@testing-library/react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientContext, OpenMessageContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageTimeline } from "../src/components/MessageTimeline.js";
import { ThreadPanel } from "../src/components/ThreadPanel.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { ToastProvider } from "../src/components/Toast.js";
import { held } from "./heldMessages.js";

/**
 * An upload reports its progress about twenty times a second (O20). Only the
 * progress bar should follow it, a few times a second, not the open timeline
 * and thread around it.
 */

/** Renders of the timeline, the thread, and the rows of sends waiting in them. */
const renders = vi.hoisted(() => ({ timeline: 0, thread: 0, rows: 0 }));
vi.mock("../src/lib/pendingSends.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/pendingSends.js")>();
  return {
    usePendingNonces: (channelId: string, threadRootId: string | null) => {
      renders[threadRootId ? "thread" : "timeline"]++;
      return real.usePendingNonces(channelId, threadRootId);
    },
    usePendingSend: (nonce: string) => {
      renders.rows++;
      return real.usePendingSend(nonce);
    },
  };
});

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
const message = (n: number, threadRootId: string | null = null): Message =>
  ({
    id: `M_${String(n).padStart(3, "0")}`,
    channelId: general.id,
    userId: sam.id,
    text: `Line ${n}`,
    seq: n,
    createdAt: n,
    editedAt: null,
    threadRootId,
    broadcast: false,
    replyCount: 0,
    reactions: [],
    files: [],
    pinned: false,
    previews: [],
    actions: [],
  }) as unknown as Message;

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an upload in progress", () => {
  it("moves its progress bar a few times a second without redrawing the timeline or thread", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const root = { ...message(1), replyCount: 1 };
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: sam,
      users: { [sam.id]: sam },
      channels: { [general.id]: general },
      memberships: { [general.id]: 40 },
      status: "online",
      ...held({
        timelines: {
          [general.id]: { items: Array.from({ length: 40 }, (_, i) => message(i + 1)) },
        },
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
        threads: { [root.id]: [message(41, root.id)] },
      }),
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue(undefined);
    vi.spyOn(client.history, "loadThread").mockResolvedValue(undefined);
    vi.spyOn(client.readMarks, "markRead").mockImplementation(() => {});
    const reporters: ((fraction: number) => void)[] = [];
    vi.spyOn(client.api, "uploadFile").mockImplementation((_channel, _file, _name, opts) => {
      reporters.push(opts?.onProgress ?? (() => {}));
      return new Promise(() => {});
    });

    render(
      <PlatformContext.Provider value={platform}>
        <ToastProvider>
          <ConfirmProvider>
            <ClientContext.Provider value={client}>
              <OpenMessageContext.Provider value={vi.fn()}>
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
              </OpenMessageContext.Provider>
            </ClientContext.Provider>
          </ConfirmProvider>
        </ToastProvider>
      </PlatformContext.Provider>,
    );
    const file = () =>
      new File(["x".repeat(1000)], "big.bin", { type: "application/octet-stream" });
    act(() => {
      client.send(general.id, "", { files: [file()] });
      client.send(general.id, "", { files: [file()], threadRootId: root.id });
    });
    await act(async () => {});
    expect(reporters).toHaveLength(2);

    let notified = 0;
    const unsubscribe = client.store.subscribe(() => notified++);
    Object.assign(renders, { timeline: 0, thread: 0, rows: 0 });
    // Two seconds of both uploads, each reporting every 50 ms.
    const ticks = 40;
    for (let tick = 1; tick <= ticks; tick++) {
      vi.setSystemTime(Date.now() + 50);
      act(() => {
        for (const report of reporters) report((tick / ticks) * 0.98);
      });
    }
    const bars = () =>
      [...document.querySelectorAll<HTMLElement>('[style*="%"]')].map((bar) => bar.style.width);
    // At most four a second for each upload; each redraws its own row and not the lists.
    expect(notified).toBeLessThanOrEqual(2 * 2 * 4);
    expect(renders.rows).toBe(notified);
    expect(renders).toMatchObject({ timeline: 0, thread: 0 });
    expect(bars()).toEqual(["88%", "88%"]);

    // The end is always shown, however soon after the last report it comes.
    act(() => {
      for (const report of reporters) report(1);
    });
    unsubscribe();
    expect(bars()).toEqual([]);
    expect(renders).toMatchObject({ timeline: 0, thread: 0 });
  });
});
