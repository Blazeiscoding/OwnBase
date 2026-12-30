import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useContext, useEffect, type ReactNode } from "react";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import {
  forgetLastOpened,
  readAheadLastOpened,
  useLastConversation,
} from "../src/lib/lastConversation.js";
import { NavigationContext } from "../src/lib/navigation.js";
import type { Platform } from "../src/platform.js";
import { WorkspaceScreen } from "../src/screens/WorkspaceScreen.js";
import { AppNotices } from "./workspaceParts.js";

const person = (id: string): User => ({
  id,
  handle: id.toLowerCase(),
  displayName: id,
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});

/** A device whose saved values live in a map, with every call recorded. */
function device(saved: Record<string, unknown> = {}, failing = false) {
  const values = new Map(Object.entries(saved));
  const set = vi.fn(async (name: string, value: unknown) => {
    if (failing) throw new Error("storage is full");
    values.set(name, value);
  });
  const platform: Platform = {
    kind: "web",
    storage: {
      get: async <T,>(name: string) => {
        if (failing) throw new Error("storage is unavailable");
        return (values.get(name) ?? null) as T | null;
      },
      set,
    },
    notify: () => {},
  };
  return { platform, values, set };
}

function open(platform: Platform, selfId: string | null, workspaceId = "W_ROCKET") {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({ self: selfId ? person(selfId) : null, workspaceId });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>{children}</ClientContext.Provider>
    </PlatformContext.Provider>
  );
  return { client, ...renderHook(() => useLastConversation(), { wrapper }) };
}

const slot = (workspaceId: string, selfId: string) =>
  `local:v1:${workspaceId}:${selfId}:last-conversation`;

describe("the conversation someone last had open", () => {
  it("is unknown until read, then kept apart per workspace and per account", async () => {
    const { platform } = device({
      [slot("W_ROCKET", "U_SAM")]: "C_DESIGN",
      [slot("W_ROCKET", "U_PRIYA")]: "C_OPS",
      [slot("W_OTHER", "U_SAM")]: "C_ELSEWHERE",
    });
    const sam = open(platform, "U_SAM");
    expect(sam.result.current.remembered).toBeUndefined();
    await waitFor(() => expect(sam.result.current.remembered).toBe("C_DESIGN"));

    const priya = open(platform, "U_PRIYA");
    await waitFor(() => expect(priya.result.current.remembered).toBe("C_OPS"));
    const elsewhere = open(platform, "U_SAM", "W_OTHER");
    await waitFor(() => expect(elsewhere.result.current.remembered).toBe("C_ELSEWHERE"));
  });

  it("saves where someone goes, once per change, and keeps quiet when saving fails", async () => {
    const { platform, values, set } = device();
    const { result } = open(platform, "U_SAM");
    await waitFor(() => expect(result.current.remembered).toBeNull());
    act(() => result.current.remember("C_DESIGN"));
    act(() => result.current.remember("C_DESIGN"));
    await waitFor(() => expect(values.get(slot("W_ROCKET", "U_SAM"))).toBe("C_DESIGN"));
    // For the account, and by address for the next start to read ahead.
    expect(set).toHaveBeenCalledTimes(2);
    act(() => result.current.remember("C_OPS"));
    await waitFor(() => expect(values.get(slot("W_ROCKET", "U_SAM"))).toBe("C_OPS"));

    const failing = open(device({}, true).platform, "U_SAM");
    await waitFor(() => expect(failing.result.current.remembered).toBeNull());
    expect(() => act(() => failing.result.current.remember("C_DESIGN"))).not.toThrow();
  });
});

describe("reading ahead as a workspace connects", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("fetches where the workspace will open, a linked message, and nothing once forgotten", async () => {
    const { platform } = device();
    const { client, result } = open(platform, "U_SAM");
    const readAhead = vi.spyOn(client.history, "readAhead").mockImplementation(() => {});
    const message = vi.spyOn(client.history, "readAheadMessage").mockResolvedValue();
    const thread = vi.spyOn(client.history, "readAheadThread").mockImplementation(() => {});
    const asked = async (target: Parameters<typeof readAheadLastOpened>[2]) => {
      readAhead.mockClear();
      await readAheadLastOpened(platform, client, target);
      return readAhead.mock.calls.map(([channelId]) => channelId);
    };
    expect(await asked(null)).toEqual([]);
    await waitFor(() => expect(result.current.remembered).toBeNull());
    act(() => result.current.remember("C_DESIGN"));
    expect(await asked(null)).toEqual(["C_DESIGN"]);
    expect(await asked({ channelId: "C_OPS" })).toEqual(["C_OPS"]);
    expect(await asked({ channelId: "C_OPS", messageId: "M_1" })).toEqual([]);
    expect(message.mock.calls).toEqual([["C_OPS", "M_1"]]);
    window.history.replaceState(
      { ownbase: { server: client.baseUrl, channelId: "C_OPS", threadRootId: "M_2" } },
      "",
    );
    expect(await asked(null)).toEqual(["C_OPS"]);
    expect(thread.mock.calls).toEqual([["C_OPS", "M_2"]]);
    // A link to a whole conversation goes there, not to the thread this page had open.
    expect(await asked({ channelId: "C_DESIGN" })).toEqual(["C_DESIGN"]);
    expect(thread).toHaveBeenCalledTimes(1);
    window.history.replaceState(null, "", "/");
    await forgetLastOpened(platform, client.baseUrl);
    expect(await asked(null)).toEqual([]);
  });
});

describe("the conversation a workspace opens at", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  const channel = (id: string, name: string): Channel => ({
    id,
    name,
    type: "public",
    topic: "",
    description: "",
    creatorId: "U_SAM",
    archived: false,
    createdAt: 0,
  });

  /**
   * Presses #design once the last conversation is known, before the screen's
   * own effect acts on it: a child's effects run first, as a press does when
   * it comes between the screen being drawn and its effects.
   */
  function EarlyPress() {
    const navigation = useContext(NavigationContext);
    const { remembered } = useLastConversation();
    useEffect(() => {
      if (remembered && !navigation?.state.channelId)
        navigation?.navigate({ to: "conversation", channelId: "C_DESIGN" });
    }, [navigation, remembered]);
    return null;
  }

  function start(banner?: ReactNode) {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { platform } = device({ [slot("W_ROCKET", "U_SAM")]: "C_OPS" });
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    client.store.setState({
      self: person("U_SAM"),
      users: { U_SAM: person("U_SAM") },
      workspaceId: "W_ROCKET",
      channels: {
        C_GENERAL: channel("C_GENERAL", "general"),
        C_DESIGN: channel("C_DESIGN", "design"),
        C_OPS: channel("C_OPS", "ops"),
      },
      memberships: { C_GENERAL: 0, C_DESIGN: 0, C_OPS: 0 },
      status: "online",
    });
    vi.spyOn(client.history, "loadTimeline").mockResolvedValue();
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <AppNotices>
            <WorkspaceScreen
              client={client}
              platform={platform}
              onLeaveWorkspace={() => {}}
              onSignedOut={() => {}}
              banner={banner}
            />
          </AppNotices>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    return client;
  }

  it("is the last one, unless another was pressed first", async () => {
    const restored = start();
    expect(await screen.findByRole("textbox", { name: "Message #ops" })).toBeInTheDocument();
    cleanup();
    restored.destroy();
    window.history.replaceState(null, "", "/");

    const pressed = start(<EarlyPress />);
    expect(await screen.findByRole("textbox", { name: /^Message #/ })).toHaveAccessibleName(
      "Message #design",
    );
    pressed.destroy();
  });
});
