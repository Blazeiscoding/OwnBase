import { useState } from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Badge } from "../src/components/Badge.js";
import { EmptyState } from "../src/components/EmptyState.js";
import { IconButton } from "../src/components/IconButton.js";
import { Menu } from "../src/components/Menu.js";
import { Select } from "../src/components/Select.js";
import { Sheet, sheetCard } from "../src/components/Sheet.js";
import { SHEET_QUERY } from "../src/lib/layout.js";
import { TextField } from "../src/components/TextField.js";
import { accessibilityProblems, drawnText } from "./accessibility.js";

afterEach(() => {
  // Unmounted before the stubs go, since vitest runs these hooks in reverse.
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an icon button", () => {
  it("is named by its label, and shows the same words as a hint after a beat on hover", () => {
    vi.useFakeTimers();
    render(<IconButton icon="settings" label="Channel settings" />);
    const button = screen.getByRole("button", { name: "Channel settings" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).not.toHaveAttribute("title");
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");

    fireEvent.pointerEnter(button, { pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(400));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Channel settings");
    fireEvent.pointerLeave(button, { pointerType: "mouse" });
    act(() => void vi.advanceTimersByTime(120));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("is never smaller than the 24 px a finger or a shaky hand needs", () => {
    render(
      <>
        <IconButton icon="close" size="small" label="Not now" />
        <IconButton icon="edit" label="Edit message" />
        <IconButton size="small" round label="Remove Priya">
          <span aria-hidden="true">×</span>
        </IconButton>
      </>,
    );
    // jsdom lays nothing out, so the size is read from the classes that set it.
    expect(screen.getByRole("button", { name: "Not now" })).toHaveClass("size-6");
    expect(screen.getByRole("button", { name: "Edit message" })).toHaveClass("size-8");
    expect(screen.getByRole("button", { name: "Remove Priya" })).toHaveClass(
      "size-6",
      "rounded-full",
    );
  });

  it("cannot be written without a label", () => {
    // @ts-expect-error A label is required: it is the only name the button has.
    render(<IconButton icon="close" />);
    expect(screen.getByRole("button")).toBeInTheDocument();
  });
});

describe("a text field", () => {
  it("says what is wrong under the field, reads it first, and marks the field invalid", async () => {
    render(
      <main>
        <p id="context">Shown to everyone.</p>
        <TextField
          label="Password"
          type="password"
          hint="At least 8 characters."
          error="Use at least 8 characters for the password."
          aria-describedby="context"
        />
      </main>,
    );
    const field = screen.getByLabelText("Password");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription(
      "Use at least 8 characters for the password. At least 8 characters. Shown to everyone.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Use at least 8 characters for the password.",
    );
    expect(await accessibilityProblems()).toEqual([]);
  });
});

describe("a select", () => {
  function choices() {
    return (
      <>
        <option value="">A new app</option>
        <option value="deploy">Deploy Bot</option>
      </>
    );
  }

  it("is named by the label above it alone, not by its options, and reads its hint", async () => {
    render(
      <main>
        <Select label="Post as" hint="The app the message comes from." defaultValue="">
          {choices()}
        </Select>
      </main>,
    );
    const select = screen.getByRole("combobox", { name: "Post as" });
    expect(select.tagName).toBe("SELECT");
    expect(screen.getByText("Post as", { selector: "label" })).not.toContainElement(select);
    expect(select).toHaveAccessibleDescription("The app the message comes from.");
    expect(select).not.toHaveAttribute("aria-invalid");
    expect(select).toHaveDisplayValue("A new app");
    expect(await accessibilityProblems()).toEqual([]);
  });
});

describe("a badge", () => {
  it("says what waits in words where it has a label, and stays out of the way where its control says it", () => {
    render(
      <>
        <button type="button">
          general
          <Badge count={2} label="2 unread mentions in general" />
        </button>
        <button type="button" aria-label="Friends, 1 new">
          <Badge count={1} dot />
        </button>
      </>,
    );
    const mentions = screen.getByRole("img", { name: "2 unread mentions in general" });
    expect(drawnText(mentions)).toBe("2");
    expect(screen.getByRole("button", { name: /2 unread mentions in general$/ })).toContainElement(
      mentions,
    );
    const friends = screen.getByRole("button", { name: "Friends, 1 new" });
    const dot = friends.querySelector("span")!;
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).toBeEmptyDOMElement();
  });

  it("is nothing at zero, pops in when something comes, and is still when it was already there", () => {
    const view = render(<Badge count={0} label="Unread" />);
    expect(screen.queryByRole("img")).toBeNull();
    view.rerender(<Badge count={3} label="Unread" />);
    expect(screen.getByRole("img", { name: "Unread" })).toHaveClass("animate-badge-in");
    view.unmount();

    render(<Badge count={3} label="Already waiting" />);
    expect(screen.getByRole("img", { name: "Already waiting" })).not.toHaveClass(
      "animate-badge-in",
    );
  });
});

describe("an empty state", () => {
  it("offers one thing to do about it", async () => {
    const user = userEvent.setup();
    const run = vi.fn();
    render(
      <main>
        <EmptyState icon="search" action={{ label: "Clear the filter", run }}>
          Nothing matched.
        </EmptyState>
      </main>,
    );
    await user.click(screen.getByRole("button", { name: "Clear the filter" }));
    expect(run).toHaveBeenCalledOnce();
    expect(await accessibilityProblems()).toEqual([]);
  });
});

describe("a sheet", () => {
  function Opener() {
    const [open, setOpen] = useState(false);
    const [chosen, setChosen] = useState("");
    return (
      <main>
        <button type="button" onClick={() => setOpen(true)}>
          Share
        </button>
        <p>{chosen}</p>
        {open && (
          <Sheet label="Share to" onClose={() => setOpen(false)}>
            <div className={`${sheetCard} p-2`}>
              <button type="button" onClick={() => setChosen("Copied.")}>
                Copy link
              </button>
            </div>
          </Sheet>
        )}
      </main>
    );
  }

  it("rises along the bottom as a named dialog, and Escape closes it and gives focus back", async () => {
    const user = userEvent.setup();
    render(<Opener />);
    const share = screen.getByRole("button", { name: "Share" });
    await user.click(share);
    const sheet = screen.getByRole("dialog", { name: "Share to" });
    expect(sheet).toHaveAttribute("aria-modal", "true");
    const frame = sheet.querySelector(".bottom-sheet")!;
    expect(frame).toHaveClass("fixed", "animate-sheet-in");
    expect(sheet.closest("[data-ownbase-modal]")).toHaveClass("bg-black/40", "animate-fade-in");
    expect(within(sheet).getByRole("button", { name: "Copy link" }).parentElement).toHaveClass(
      "surface-float",
      "rounded-2xl",
    );
    // The page behind it is out of reach while it is open.
    expect(share.closest("[inert]")).not.toBeNull();
    expect(await accessibilityProblems(sheet)).toEqual([]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(share).toHaveFocus();
  });

  it("is how a menu opens on a touch phone, keeping its one trigger to give focus back to", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === SHEET_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <main>
        <Menu
          sheet
          label="Actions for general"
          tooltip="More"
          header={() => <p>Quick reactions</p>}
          items={[{ id: "mute", label: "Mute", onSelect }]}
        />
        <Menu label="Actions for random" items={[{ id: "mute", label: "Mute", onSelect }]} />
      </main>,
    );
    const trigger = screen.getByRole("button", { name: "Actions for general" });
    await user.click(trigger);
    const menu = screen.getByRole("menu", { name: "Actions for general" });
    expect(menu.closest(".bottom-sheet")).not.toBeNull();
    expect(menu).toHaveClass("surface-float", "rounded-2xl");
    expect(screen.getByText("Quick reactions").parentElement).toHaveClass("surface-float");
    expect(screen.getByRole("menuitem", { name: "Mute" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Actions for general" })).toBe(trigger);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("menu").closest<HTMLElement>("[data-ownbase-modal]")!);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();

    // A menu that does not ask for a sheet stays a dropdown on the same phone.
    await user.click(screen.getByRole("button", { name: "Actions for random" }));
    expect(
      screen.getByRole("menu", { name: "Actions for random" }).closest(".bottom-sheet"),
    ).toBeNull();
  });
});
