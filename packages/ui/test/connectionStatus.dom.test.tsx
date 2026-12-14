import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { Sidebar } from "../src/components/Sidebar.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";
import { renderPart } from "./workspaceParts.js";

/**
 * A screen reader often says nothing of a status region made together with
 * its words, so the regions that say the connection dropped are there from
 * the start, and only their words change (as Toast's are).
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

function client(status: "online" | "connecting" = "online") {
  const made = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  made.store.setState({
    self: sam,
    users: { [sam.id]: sam },
    channels: { [general.id]: general },
    status,
    workspaceName: "Rocket Team",
  });
  return made;
}

const status = (to: "online" | "reconnecting", of: WorkspaceClient) =>
  act(() => of.store.setState({ status: to }));
const saying = (where: HTMLElement, words: string | RegExp) =>
  within(where)
    .queryAllByRole("status")
    .find((region) =>
      typeof words === "string" ? region.textContent === words : words.test(region.textContent!),
    );

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the sidebar's connection status", () => {
  it("is said in a region that was already there, and says when the workspace is back after a short drop", async () => {
    vi.useFakeTimers();
    const workspace = client();
    renderPart(workspace, <Sidebar />);
    const nav = screen.getByRole("navigation");
    const regions = within(nav).queryAllByRole("status");
    status("reconnecting", workspace);
    const down = saying(nav, "reconnecting…");
    expect(down).toBeDefined();
    expect(regions).toContain(down);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    status("online", workspace);
    expect(down).toHaveTextContent("Back online");
    // Said once, then quiet, so it is not found again later as news.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(down).toHaveTextContent("");
    vi.useRealTimers();
    expect(await accessibilityProblems(nav)).toEqual([]);
  });

  it("leaves a long drop's return to the message box, which said it was down", () => {
    vi.useFakeTimers();
    const workspace = client();
    renderPart(workspace, <Sidebar />);
    const nav = screen.getByRole("navigation");
    status("reconnecting", workspace);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    status("online", workspace);
    expect(saying(nav, "Back online")).toBeUndefined();
  });

  it("says nothing about being back when the workspace first connects", () => {
    const workspace = client("connecting");
    renderPart(workspace, <Sidebar />);
    const nav = screen.getByRole("navigation");
    status("online", workspace);
    expect(saying(nav, "Back online")).toBeUndefined();
  });
});

describe("the composer's connection notice", () => {
  it("says nothing of a blip", () => {
    vi.useFakeTimers();
    const workspace = client();
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={workspace}>
          <Composer channelId={general.id} placeholder="Message #general" />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    status("reconnecting", workspace);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    status("online", workspace);
    expect(screen.queryByText("Back online")).toBeNull();
    expect(screen.queryByText(/Reconnecting to the workspace/)).toBeNull();
  });

  it("is said in a region that was already there, which says when the workspace is back", async () => {
    vi.useFakeTimers();
    const workspace = client();
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={workspace}>
          <main aria-label="Conversation">
            <Composer channelId={general.id} placeholder="Message #general" />
          </main>
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const main = screen.getByRole("main");
    const regions = within(main).queryAllByRole("status");
    status("reconnecting", workspace);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    const down = saying(main, /^Reconnecting to the workspace…/);
    expect(down).toBeDefined();
    expect(regions).toContain(down);
    status("online", workspace);
    expect(down).toHaveTextContent("Back online");
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(down).toHaveTextContent("");
    vi.useRealTimers();
    expect(await accessibilityProblems(main)).toEqual([]);
  });
});
