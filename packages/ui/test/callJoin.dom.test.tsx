import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { HuddleButton } from "../src/components/HuddleBar.js";
import { writeRoute } from "../src/lib/route.js";
import type { Platform } from "../src/platform.js";
import { noiseFilter } from "../src/lib/noiseFilter.js";

const owner: User = {
  id: "U_OWNER",
  handle: "owner",
  displayName: "Owner",
  role: "owner",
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
  creatorId: owner.id,
  archived: false,
  createdAt: 0,
};
const clients: WorkspaceClient[] = [];
afterEach(() => {
  // Unmount before the globals go: the setup file's cleanup runs after this
  // hook, and a screen still mounting would reach for matchMedia without them.
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

function setup(read: () => Promise<unknown>) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "synthetic-test-token");
  clients.push(client);
  client.store.setState({
    self: owner,
    users: { [owner.id]: owner },
    workspaceId: "W_CALLS",
    channels: { [general.id]: general },
    memberships: { [general.id]: 0 },
    status: "online",
  });
  // This fixture tests call admission in #general, independently of async
  // last-conversation restoration. Start with that conversation selected.
  writeRoute(client.baseUrl, { channelId: general.id, threadRootId: null }, "replace");
  const get = vi.fn(
    async <T,>(key: string) => (key === "call-preferences" ? await read() : null) as T | null,
  );
  const platform: Platform = {
    kind: "web",
    storage: { get: get as Platform["storage"]["get"], set: async () => {} },
    notify: () => {},
  };
  const join = vi.spyOn(client.calls, "joinHuddle").mockResolvedValue();
  const wrap = (component: React.ReactNode) => (
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>{component}</ClientContext.Provider>
    </PlatformContext.Provider>
  );
  return { client, platform, get, join, wrap };
}

describe("preference-aware huddle admission (N04)", () => {
  it("waits for a held valid microphone-off choice before the header joins", async () => {
    const saved = deferred<unknown>();
    const { join, get, wrap } = setup(() => saved.promise);
    render(wrap(<HuddleButton channelId={general.id} />));
    await userEvent.setup().click(screen.getByRole("button", { name: "Start a huddle" }));
    expect(join).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start a huddle" })).toBeDisabled();
    await act(async () => saved.resolve({ joinMuted: true }));
    await waitFor(() =>
      expect(join).toHaveBeenCalledWith(general.id, { muted: true, noiseFilter }),
    );
    expect(get).toHaveBeenCalledWith("call-preferences", { strict: true });
  });

  it("cancels a pending header join when its channel changes", async () => {
    const saved = deferred<unknown>();
    const { join, wrap } = setup(() => saved.promise);
    const mounted = render(wrap(<HuddleButton channelId={general.id} />));
    await userEvent.setup().click(screen.getByRole("button", { name: "Start a huddle" }));
    mounted.rerender(wrap(<HuddleButton channelId="C_DIFFERENT" />));
    await act(async () => saved.resolve({ joinMuted: true }));
    expect(join).not.toHaveBeenCalled();
  });

  it.each(["damaged", [], {}, { joinMuted: "yes" }])(
    "keeps the microphone off for unreadable preference %j",
    async (saved) => {
      const { join, wrap } = setup(async () => saved);
      render(wrap(<HuddleButton channelId={general.id} />));
      await userEvent.setup().click(screen.getByRole("button", { name: "Start a huddle" }));
      await waitFor(() =>
        expect(join).toHaveBeenCalledWith(general.id, { muted: true, noiseFilter }),
      );
    },
  );
});
