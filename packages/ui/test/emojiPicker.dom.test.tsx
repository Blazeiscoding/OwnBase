import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmojiPicker } from "../src/components/EmojiPicker.js";
import { createStore } from "zustand/vanilla";
import type { WorkspaceClient } from "@ownbase/client-core";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

// The window the picker asks for is held above it, by the workspace.
const { openCustomEmoji } = vi.hoisted(() => ({ openCustomEmoji: vi.fn() }));
vi.mock("../src/components/CustomEmojiHost.js", () => ({ openCustomEmoji }));

/** A picker on a device of its own, so what one test picks is not the next one's first row. */
function picker(saved: unknown = null) {
  const stored = { value: saved };
  const platform = {
    storage: {
      get: async () => stored.value,
      set: async (_key: string, value: unknown) => {
        stored.value = value;
      },
    },
  } as unknown as Platform;
  const onPick = vi.fn();
  const view = render(
    <PlatformContext.Provider value={platform}>
      {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the picker as the app opens it, into its search */}
      <EmojiPicker onPick={onPick} autoFocus />
    </PlatformContext.Provider>,
  );
  const again = () => {
    view.unmount();
    render(
      <PlatformContext.Provider value={platform}>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the picker as the app opens it, into its search */}
        <EmojiPicker onPick={onPick} autoFocus />
      </PlatformContext.Provider>,
    );
  };
  return {
    onPick,
    again,
    user: userEvent.setup(),
    search: () => screen.getByRole("combobox", { name: "Search emoji" }),
  };
}

/** The option the search box points the screen reader at. */
const pointedAt = (box: HTMLElement) =>
  document.getElementById(box.getAttribute("aria-activedescendant") ?? "");

describe("the emoji picker", () => {
  it("offers Slack's sections, and draws a far one only once it is asked for", async () => {
    const { user } = picker();
    const marks = screen.getByRole("group", { name: "Emoji categories" });
    expect(
      within(marks)
        .getAllByRole("button")
        .map((mark) => mark.getAttribute("aria-label")),
    ).toEqual([
      "Frequently used",
      "Smileys & People",
      "Animals & Nature",
      "Food & Drink",
      "Activity",
      "Travel & Places",
      "Objects",
      "Symbols",
      "Flags",
    ]);
    expect(screen.getByRole("group", { name: "Smileys & People" })).toBeInTheDocument();
    // Held at its height until it comes near, so opening does not make every emoji.
    expect(screen.queryByRole("option", { name: "India Flag" })).not.toBeInTheDocument();
    await user.click(within(marks).getByRole("button", { name: "Flags" }));
    expect(screen.getByRole("option", { name: "India Flag" })).toBeInTheDocument();
    expect(within(marks).getByRole("button", { name: "Flags" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(pointedAt(screen.getByRole("combobox", { name: "Search emoji" }))).toHaveAccessibleName(
      "Chequered Flag",
    );
  });

  it("moves a row at a time with the arrows, from one section into the next", async () => {
    const { user, search } = picker();
    expect(search()).toHaveFocus();
    const frequent = within(screen.getByRole("group", { name: "Frequently used" })).getAllByRole(
      "option",
    );
    expect(pointedAt(search())).toBe(frequent[0]);
    await user.keyboard("{ArrowDown}");
    expect(pointedAt(search())).toBe(frequent[9]);
    // Below the last row of one section is the first of the next.
    await user.keyboard("{ArrowDown}");
    expect(pointedAt(search())).toHaveAccessibleName("Grinning Face");
    await user.keyboard("{ArrowRight}");
    expect(pointedAt(search())).toHaveAccessibleName("Grinning Face with Big Eyes");
    await user.keyboard("{ArrowUp}");
    expect(pointedAt(search())).toBe(frequent[10]);
  });

  it("draws and writes emoji in the skin tone chosen, and keeps it", async () => {
    const { user, search, onPick, again } = picker();
    await user.click(screen.getByRole("button", { name: "Skin tone: Default" }));
    const tones = screen.getByRole("radiogroup", { name: "Skin tone" });
    expect(within(tones).getByRole("radio", { name: "Default" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(within(tones).getByRole("radio", { name: "Dark" }));
    expect(search()).toHaveFocus();
    expect(screen.getAllByRole("option", { name: "Thumbs Up" })[0]).toHaveTextContent("👍🏿");
    await user.type(search(), "wave{Enter}");
    expect(onPick).toHaveBeenCalledWith("👋🏿");
    again();
    expect(await screen.findByRole("button", { name: "Skin tone: Dark" })).toBeInTheDocument();
  });

  it("takes one Tab stop for the skin tones, moves along them with the arrows, and closes them on Escape", async () => {
    const { user, onPick } = picker();
    await user.click(screen.getByRole("button", { name: "Skin tone: Default" }));
    const tones = screen.getByRole("radiogroup", { name: "Skin tone" });
    const radio = (name: string) => within(tones).getByRole("radio", { name });
    expect(radio("Default")).toHaveFocus();
    // Only the tone in use is in the Tab order.
    expect(
      within(tones)
        .getAllByRole("radio")
        .map((tone) => tone.tabIndex),
    ).toEqual([0, -1, -1, -1, -1, -1]);
    expect(await accessibilityProblems(tones)).toEqual([]);
    await user.keyboard("{ArrowRight}");
    expect(radio("Light")).toHaveFocus();
    expect(radio("Light")).toHaveAttribute("aria-checked", "true");
    expect(radio("Light")).toHaveAttribute("tabindex", "0");
    expect(radio("Default")).toHaveAttribute("tabindex", "-1");
    await user.keyboard("{End}");
    expect(radio("Dark")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(radio("Default")).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowUp}");
    expect(radio("Medium-dark")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("radiogroup", { name: "Skin tone" })).toBeNull();
    expect(screen.getByRole("button", { name: "Skin tone: Medium-dark" })).toHaveFocus();
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("the emoji picker in a workspace with its own emoji (J12)", () => {
  function inWorkspace(role: "member" | "guest", adminsOnly = false) {
    const platform = {
      storage: { get: async () => null, set: async () => undefined },
    } as unknown as Platform;
    const client = {
      store: createStore(() => ({
        self: { id: "U1", role },
        emojiAddingAdminsOnly: adminsOnly,
        customEmoji: {
          "party-parrot": { id: "E1", name: "party-parrot", createdBy: "U1" },
          "ship-it": { id: "E2", name: "ship-it", createdBy: "U2" },
        },
      })),
      emojiPictures: { peek: () => "blob:emoji", load: async () => "blob:emoji" },
    } as unknown as WorkspaceClient;
    const onPick = vi.fn();
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the picker as the app opens it, into its search */}
          <EmojiPicker onPick={onPick} autoFocus />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    return { onPick, user: userEvent.setup() };
  }

  it("lists them under Custom, after the ones used most, and picks one as its :name:", async () => {
    const { onPick, user } = inWorkspace("member");
    const marks = screen.getByRole("group", { name: "Emoji categories" });
    const labels = within(marks)
      .getAllByRole("button")
      .map((mark) => mark.getAttribute("aria-label"));
    expect(labels.slice(0, 3)).toEqual(["Frequently used", "Custom", "Smileys & People"]);
    expect(labels.at(-1)).toBe("Flags");
    const custom = screen.getByRole("group", { name: "Custom" });
    expect(
      within(custom)
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-label")),
    ).toEqual([":party-parrot:", ":ship-it:"]);
    await user.click(within(custom).getByRole("option", { name: ":ship-it:" }));
    expect(onPick).toHaveBeenCalledWith(":ship-it:");
  });

  it("offers Add emoji only to those who may add", () => {
    inWorkspace("guest");
    expect(screen.queryByRole("button", { name: "Add emoji" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Custom emoji" })).toBeNull();
  });
});
