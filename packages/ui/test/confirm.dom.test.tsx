import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider, useConfirm } from "../src/components/Confirm.js";
import { Dialog } from "../src/components/Dialog.js";
import { accessibilityProblems } from "./accessibility.js";

function DestructiveQuestion({ answered }: { answered: (answer: boolean) => void }) {
  const confirm = useConfirm();
  return (
    <button
      type="button"
      onClick={() => {
        void confirm({
          title: "Delete this message?",
          body: "Everyone in the conversation stops seeing it.",
          confirmLabel: "Delete",
          destructive: true,
        }).then(answered);
      }}
    >
      Ask to delete
    </button>
  );
}

describe("shared confirmations", () => {
  it("names the consequence, starts a destructive question on Cancel, and returns focus", async () => {
    const user = userEvent.setup();
    const answered = vi.fn();
    render(
      <ConfirmProvider>
        <Dialog title="Conversation" onClose={() => {}}>
          <DestructiveQuestion answered={answered} />
        </Dialog>
      </ConfirmProvider>,
    );

    const lower = screen.getByRole("dialog", { name: "Conversation" });
    const opener = screen.getByRole("button", { name: "Ask to delete" });
    await user.click(opener);
    const question = screen.getByRole("dialog", { name: "Delete this message?" });
    expect(question).toHaveAccessibleDescription("Everyone in the conversation stops seeing it.");
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(lower.parentElement).toHaveAttribute("inert");
    expect(await accessibilityProblems(question)).toEqual([]);

    await user.keyboard("{Escape}");
    expect(question).not.toBeInTheDocument();
    expect(answered).toHaveBeenCalledWith(false);
    expect(opener).toHaveFocus();
    expect(lower.parentElement).not.toHaveAttribute("inert");

    await user.click(opener);
    await user.click(
      within(screen.getByRole("dialog", { name: "Delete this message?" })).getByRole("button", {
        name: "Delete",
      }),
    );
    expect(answered).toHaveBeenLastCalledWith(true);
  });

  it("cancels a question replaced by a newer one, without a stale answer closing the new dialog", async () => {
    let ask: ReturnType<typeof useConfirm> | null = null;
    function Capture() {
      ask = useConfirm();
      return null;
    }
    render(
      <ConfirmProvider>
        <Capture />
      </ConfirmProvider>,
    );

    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = ask!({ title: "Repeated question?", confirmLabel: "First" });
      second = ask!({ title: "Repeated question?", confirmLabel: "Second" });
    });
    await expect(first).resolves.toBe(false);
    expect(screen.getAllByRole("dialog", { name: "Repeated question?" })).toHaveLength(1);
    const latest = screen.getByRole("dialog", { name: "Repeated question?" });
    expect(within(latest).getByRole("button", { name: "Second" })).toHaveFocus();

    await userEvent.setup().click(within(latest).getByRole("button", { name: "Second" }));
    await expect(second).resolves.toBe(true);
  });

  it("answers no when the component that asked goes away", async () => {
    let ask: ReturnType<typeof useConfirm> | null = null;
    function Capture() {
      ask = useConfirm();
      return null;
    }
    const view = render(
      <ConfirmProvider>
        <Capture />
      </ConfirmProvider>,
    );
    let answer!: Promise<boolean>;
    act(() => {
      answer = ask!({ title: "Delete this old message?", confirmLabel: "Delete" });
    });
    expect(screen.getByRole("dialog", { name: "Delete this old message?" })).toBeVisible();

    view.rerender(
      <ConfirmProvider>
        <p>The message is gone.</p>
      </ConfirmProvider>,
    );
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("dialog", { name: "Delete this old message?" })).toBeNull();
  });
});
