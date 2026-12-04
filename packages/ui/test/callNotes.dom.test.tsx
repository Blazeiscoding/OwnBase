import { describe, expect, it, vi } from "vitest";
import { act, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { HuddleNotes, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { webPlatform } from "../src/platform.js";
import { HuddleControls } from "../src/components/HuddleControls.js";
import { NotesBadge } from "../src/components/CallNotes.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * Call notes in the call (K30b): offered in its menu when the workspace
 * writes them down, and once they start, everyone in the call is asked
 * whether their voice goes in, someone who joins later too, until they say.
 */
const person = (id: string, displayName: string): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});
const sam = person("U_SAM", "Sam");
const olive = person("U_OLIVE", "Olive");

const notesOf = (over: Partial<HuddleNotes> = {}): HuddleNotes => ({
  channelId: "C_GENERAL",
  startedBy: olive.id,
  startedAt: 0,
  host: "localhost:8000",
  included: [],
  leftOut: [],
  ...over,
});

function call(state: { notes?: HuddleNotes; offered?: boolean; inCall?: string[] } = {}) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: { U_SAM: sam, U_OLIVE: olive },
    status: "online",
    ai: { summaries: true, translation: true, notes: state.offered ?? true },
    huddles: { C_GENERAL: state.inCall ?? [sam.id, olive.id] },
    huddleNotes: state.notes ? { C_GENERAL: state.notes } : {},
    huddle: {
      channelId: "C_GENERAL",
      micMuted: false,
      cameraOn: false,
      sharingScreen: false,
      localCameraStream: null,
      localScreenStream: null,
      speaking: false,
      micLost: false,
      peers: [],
    },
  });
  const setNotes = vi.spyOn(client, "setNotes").mockImplementation(() => {});
  const chooseNotes = vi.spyOn(client, "chooseNotes").mockImplementation(() => {});
  render(
    <PlatformContext.Provider value={webPlatform()}>
      <ClientContext.Provider value={client}>
        <HuddleControls onOpenSettings={() => {}} />
        <NotesBadge channelId="C_GENERAL" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const set = (notes: HuddleNotes | null) =>
    act(() => client.store.setState({ huddleNotes: notes ? { C_GENERAL: notes } : {} }));
  return { client, setNotes, chooseNotes, set };
}

async function menuItems(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "More call options" }));
  const names = (await screen.findAllByRole("menuitem")).map((item) => item.textContent ?? "");
  await user.keyboard("{Escape}");
  return names;
}

describe("call notes in the call", () => {
  it("are offered in the call's menu only when the workspace writes them down", async () => {
    const user = userEvent.setup();
    const { setNotes } = call();
    await user.click(screen.getByRole("button", { name: "More call options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Take notes/ }));
    expect(setNotes).toHaveBeenCalledWith(true);
    // Nothing is asked of anyone before notes start.
    expect(screen.queryByRole("group", { name: "Call notes" })).toBeNull();
    expect(screen.queryByText("Notes")).toBeNull();
  });

  it("are not offered without a transcription server", async () => {
    const user = userEvent.setup();
    call({ offered: false });
    expect((await menuItems(user)).some((name) => name.includes("notes"))).toBe(false);
  });

  it("ask someone who joins later whether their voice goes in, naming where it goes", async () => {
    const user = userEvent.setup();
    const { chooseNotes, set } = call({ notes: notesOf() });
    const asked = screen.getByRole("group", { name: "Call notes" });
    expect(within(asked).getByRole("status")).toHaveTextContent(
      "Notes are being taken. Your voice is sent to localhost:8000 to write them.",
    );
    expect(screen.getByText("Notes")).toBeVisible();
    expect(await accessibilityProblems(asked)).toEqual([]);

    await user.click(within(asked).getByRole("button", { name: "Include me" }));
    expect(chooseNotes).toHaveBeenLastCalledWith(true);
    set(notesOf({ included: [sam.id] }));
    expect(within(asked).getByRole("status")).toHaveTextContent(
      "Notes are being taken with your voice, which is sent to localhost:8000 to write them.",
    );
    expect(within(asked).queryByRole("button", { name: "Include me" })).toBeNull();

    // A change of mind is always one press away.
    await user.click(within(asked).getByRole("button", { name: "Leave out my voice" }));
    expect(chooseNotes).toHaveBeenLastCalledWith(false);
    set(notesOf({ leftOut: [sam.id] }));
    expect(within(asked).getByRole("status")).toHaveTextContent(
      "Notes are being taken without your voice.",
    );
    expect(within(asked).getByRole("button", { name: "Include me" })).toBeVisible();
    expect(within(asked).queryByRole("button", { name: "Leave out my voice" })).toBeNull();

    set(null);
    expect(screen.queryByRole("group", { name: "Call notes" })).toBeNull();
    expect(screen.queryByText("Notes")).toBeNull();
  });

  it("are stopped by whoever started them, or by anyone once they have left", async () => {
    const user = userEvent.setup();
    const { client, setNotes } = call({ notes: notesOf() });
    // Olive started them and is still in the call.
    expect((await menuItems(user)).some((name) => name.includes("notes"))).toBe(false);

    act(() => client.store.setState({ huddles: { C_GENERAL: [sam.id] } }));
    await user.click(screen.getByRole("button", { name: "More call options" }));
    await user.click(await screen.findByRole("menuitem", { name: /Stop notes/ }));
    expect(setNotes).toHaveBeenCalledWith(false);
  });

  it("are stopped by the person who started them", async () => {
    const user = userEvent.setup();
    call({ notes: notesOf({ startedBy: sam.id }) });
    expect(await menuItems(user)).toContainEqual(expect.stringContaining("Stop notes"));
  });
});
