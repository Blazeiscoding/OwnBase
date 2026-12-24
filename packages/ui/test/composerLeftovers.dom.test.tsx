import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { WorkspaceClient, draftKey } from "@ownbase/client-core";
import type { Channel, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { useDraftSync } from "../src/lib/useDraftSync.js";
import type { Platform } from "../src/platform.js";
import { render } from "./render.js";

/** What a message box must let go of: words already sent, and choices made in another conversation. */
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
};

const self: User = {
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

function signedIn() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self,
    users: { U_SAM: self },
    channels: { [general.id]: general },
    status: "online",
  });
  const inWorkspace = (children: ReactNode) => (
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>{children}</ClientContext.Provider>
    </PlatformContext.Provider>
  );
  return { client, inWorkspace };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("words that were sent", () => {
  it("do not come back when their draft was about to be saved", () => {
    vi.useFakeTimers();
    const { client, inWorkspace } = signedIn();
    const key = draftKey(general.id);
    const { result } = renderHook(() => useDraftSync(key, null), {
      wrapper: ({ children }) => inWorkspace(children),
    });
    act(() => result.current.edit("on my way"));
    // A busy device: the save comes due after the box is emptied and before it is drawn again.
    act(() => {
      result.current.clear(key);
      vi.advanceTimersByTime(300);
    });
    expect(result.current.text).toBe("");
    expect(client.state.drafts[key] ?? "").toBe("");
  });
});

describe("choices made in one conversation", () => {
  const thread = (id: string) => (
    <Composer key="composer" channelId={general.id} threadRootId={id} placeholder="Reply" />
  );

  it("do not follow into the next: Also send to channel, and what /gif found", async () => {
    const user = userEvent.setup();
    const { client, inWorkspace } = signedIn();
    vi.spyOn(client, "send").mockReturnValue({ kind: "in_app", name: "gif", args: "cat" });
    const { rerender } = render(inWorkspace(thread("M_ONE")));
    const box = screen.getByRole("textbox", { name: "Reply" });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, "/gif cat{Enter}");
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeVisible();
    const also = screen.getByRole("checkbox", { name: "Also send to channel" });
    await user.click(also);
    expect(also).toBeChecked();

    rerender(inWorkspace(thread("M_TWO")));
    await waitFor(() => expect(also).not.toBeChecked());
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});
