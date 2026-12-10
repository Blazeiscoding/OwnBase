import { useState } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Modal, hasOpenModal } from "../src/components/Modal.js";

function Stacked({ removeLower = false }: { removeLower?: boolean }) {
  const [lower, setLower] = useState(false);
  const [upper, setUpper] = useState(false);
  return (
    <>
      <button onClick={() => setLower(true)}>Open settings</button>
      {lower && !removeLower && (
        <Modal title="Settings" onClose={() => setLower(false)}>
          <button onClick={() => setUpper(true)}>Open app form</button>
        </Modal>
      )}
      {upper && (
        <Modal title="App form" onClose={() => setUpper(false)}>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the test is about how layers treat a field focused on open */}
          <input aria-label="App answer" autoFocus />
          <button
            onClick={() => {
              setLower(false);
              setUpper(false);
            }}
          >
            Close both
          </button>
        </Modal>
      )}
    </>
  );
}

async function openStack() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Open settings" }));
  await user.click(screen.getByRole("button", { name: "Open app form" }));
  return user;
}

describe("modal keyboard and focus ownership", () => {
  it("closes only the foreground layer and returns focus through its openers", async () => {
    const { container } = render(<Stacked />);
    const user = await openStack();
    const lower = screen.getByRole("dialog", { name: "Settings" });
    const upper = screen.getByRole("dialog", { name: "App form" });
    expect(container).toHaveAttribute("inert");
    expect(lower.parentElement).toHaveAttribute("inert");
    expect(upper.parentElement).not.toHaveAttribute("inert");
    expect(screen.getByRole("textbox", { name: "App answer" })).toHaveFocus();
    expect(hasOpenModal()).toBe(true);

    // Even a synthetic press cannot dismiss the covered backdrop.
    fireEvent.mouseDown(lower.parentElement!);
    expect(lower).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(upper).not.toBeInTheDocument();
    expect(lower).toBeInTheDocument();
    expect(within(lower).getByRole("button", { name: "Open app form" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open settings" })).toHaveFocus();
    expect(container).not.toHaveAttribute("inert");
    expect(hasOpenModal()).toBe(false);
  });

  it("returns focus to a button pressed in Safari, which leaves focus on the page", async () => {
    render(<Stacked />);
    // As Safari presses a button: the pointer goes down and it is clicked,
    // but focus does not move to it.
    const opener = screen.getByRole("button", { name: "Open settings" });
    fireEvent.pointerDown(opener);
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("gives focus to what holds the opener when the opener went out of sight", async () => {
    // A message's toolbar shows only while the pointer is over the message.
    function Message() {
      const [picking, setPicking] = useState(false);
      return (
        <div role="article" aria-label="Message from Sam" tabIndex={-1}>
          <div hidden={picking}>
            <button onClick={() => setPicking(true)}>Add a reaction</button>
          </div>
          {picking && (
            <Modal title="Add a reaction" onClose={() => setPicking(false)}>
              {/* eslint-disable-next-line jsx-a11y/no-autofocus -- the test is about how layers treat a field focused on open */}
              <input aria-label="Search emoji" autoFocus />
            </Modal>
          )}
        </div>
      );
    }
    render(<Message />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add a reaction" }));
    expect(screen.getByRole("textbox", { name: "Search emoji" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Message from Sam" })).toHaveFocus();
  });

  it("respects consumed, composing, and nondismissible Escape events", async () => {
    const close = vi.fn();
    const content = (dismissible: boolean, consume: boolean) => (
      <Modal title="Edit details" onClose={close} dismissible={dismissible}>
        <input
          aria-label="Details"
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the test types into a field focused on open
          autoFocus
          onKeyDown={(event) => {
            if (consume && event.key === "Escape") event.preventDefault();
          }}
        />
      </Modal>
    );
    const { rerender } = render(content(true, false));
    const input = screen.getByRole("textbox", { name: "Details" });
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(close).not.toHaveBeenCalled();
    rerender(content(true, true));
    await userEvent.setup().keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
    rerender(content(false, false));
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(close).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(close).not.toHaveBeenCalled();
    rerender(content(true, false));
    await userEvent.setup().keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
  });

  it("wraps Tab past hidden, disabled, and negative-tabindex controls", async () => {
    render(
      <Modal title="Choose action" onClose={() => {}}>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- Tab order is counted from a control focused on open */}
        <button autoFocus>First</button>
        <button>Last</button>
        <button tabIndex={-1}>Programmatic only</button>
        <button hidden>Hidden</button>
        <button style={{ visibility: "hidden" }}>Invisible</button>
        <fieldset disabled>
          <button>Disabled by fieldset</button>
        </fieldset>
      </Modal>,
    );
    const user = userEvent.setup();
    await user.tab();
    expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
  });

  it("restores pre-existing inert state and isolates body children added while open", async () => {
    const existing = document.createElement("aside");
    existing.setAttribute("inert", "retained");
    document.body.append(existing);
    const added = document.createElement("button");
    added.textContent = "Added outside";
    const { unmount } = render(
      <Modal title="Settings" onClose={() => {}}>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- a dialog with a control focused on open, as the app's dialogs are */}
        <button autoFocus>Inside</button>
      </Modal>,
    );
    try {
      document.body.append(added);
      await waitFor(() => expect(added).toHaveAttribute("inert"));
      // jsdom does not implement inert focus suppression, so this additionally
      // exercises the shared guard used for unexpected programmatic focus.
      act(() => added.focus());
      expect(screen.getByRole("button", { name: "Inside" })).toHaveFocus();
      unmount();
      expect(existing).toHaveAttribute("inert", "retained");
      expect(added).not.toHaveAttribute("inert");
    } finally {
      existing.remove();
      added.remove();
    }
  });

  it("leaves a ringing call answerable over a dialog: not inert, in Tab's round, Esc back", async () => {
    const call = document.createElement("div");
    call.setAttribute("data-ownbase-call", "");
    const join = document.createElement("button");
    join.textContent = "Join";
    call.append(join);
    const { unmount } = render(
      <Modal title="Settings" onClose={() => {}}>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus -- a dialog with a control focused on open, as the app's dialogs are */}
        <button autoFocus>First</button>
        <button>Last</button>
      </Modal>,
    );
    try {
      document.body.append(call);
      const user = userEvent.setup();
      await user.tab();
      expect(screen.getByRole("button", { name: "Last" })).toHaveFocus();
      expect(call).not.toHaveAttribute("inert");
      await user.tab();
      expect(join).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
      await user.tab({ shift: true });
      expect(join).toHaveFocus();
      // Esc from the call goes back to the dialog, which stays open.
      await user.keyboard("{Escape}");
      expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "First" })).toHaveFocus();
      // A click on the call keeps focus there.
      act(() => join.focus());
      expect(join).toHaveFocus();
    } finally {
      unmount();
      call.remove();
    }
  });
});
