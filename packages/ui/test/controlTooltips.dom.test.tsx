import { beforeAll, describe, expect, it, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { FormattingToolbar } from "../src/components/FormattingToolbar.js";
import { accessibilityProblems } from "./accessibility.js";

// jsdom has no media pipeline: a video only needs somewhere to put a stream.
beforeAll(() => {
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});

/** Tab to a control, and read the hint it shows and how it is described. */
async function tabTo(user: ReturnType<typeof userEvent.setup>, control: HTMLElement) {
  for (let presses = 0; presses < 20 && document.activeElement !== control; presses++) {
    await user.tab();
  }
  expect(control).toHaveFocus();
  return screen.getByRole("tooltip");
}

/** The link and quote handlers every toolbar takes. */
const linkHandlers = () => ({ onLink: vi.fn(), onQuote: vi.fn(), onLinkDone: vi.fn() });

describe("compact controls explain themselves with the shared tooltip", () => {
  it("names each formatting button and its shortcut, and still formats", async () => {
    const user = userEvent.setup();
    const { onLink, onQuote, onLinkDone } = linkHandlers();
    const onFormat = vi.fn();
    const onList = vi.fn();
    const { container } = render(
      <FormattingToolbar
        onFormat={onFormat}
        onList={onList}
        onInsert={() => {}}
        preview={false}
        onTogglePreview={() => {}}
        onLink={onLink}
        onQuote={onQuote}
        onLinkDone={onLinkDone}
      />,
    );
    expect(container.querySelector("[title]")).toBeNull();

    const bold = screen.getByRole("button", { name: "Bold" });
    expect(await tabTo(user, bold)).toHaveTextContent("Bold. Shortcut: Ctrl B");
    expect(bold).toHaveAccessibleDescription("Bold. Shortcut: Ctrl B");

    const italic = screen.getByRole("button", { name: "Italic" });
    expect(await tabTo(user, italic)).toHaveTextContent("Italic. Shortcut: Ctrl I");

    const strike = screen.getByRole("button", { name: "Strikethrough" });
    expect(await tabTo(user, strike)).toHaveTextContent("Strikethrough. Shortcut: Ctrl Shift X");

    const code = screen.getByRole("button", { name: "Inline code" });
    expect(await tabTo(user, code)).toHaveTextContent("Inline code. Shortcut: Ctrl E");
    expect(await accessibilityProblems(container)).toEqual([]);

    await user.keyboard("{Enter}");
    expect(onFormat).toHaveBeenLastCalledWith("`", "text");
    await user.click(screen.getByRole("button", { name: "Code block" }));
    expect(onFormat).toHaveBeenLastCalledWith("```", "code", true);

    const bullets = screen.getByRole("button", { name: "Bulleted list" });
    expect(await tabTo(user, bullets)).toHaveTextContent("Bulleted list. Shortcut: Ctrl Shift 8");
    await user.keyboard("{Enter}");
    expect(onList).toHaveBeenLastCalledWith("bullets");
    const numbers = screen.getByRole("button", { name: "Numbered list" });
    expect(await tabTo(user, numbers)).toHaveTextContent("Numbered list. Shortcut: Ctrl Shift 7");
    await user.click(numbers);
    expect(onList).toHaveBeenLastCalledWith("numbers");

    const quote = screen.getByRole("button", { name: "Quote" });
    expect(await tabTo(user, quote)).toHaveTextContent("Quote. Shortcut: Ctrl Shift 9");
    await user.keyboard("{Enter}");
    expect(onQuote).toHaveBeenCalledOnce();
  });

  it("asks for a link's address in the window, and refuses what is not one", async () => {
    const user = userEvent.setup();
    const { onLink, onQuote, onLinkDone } = linkHandlers();
    const { container } = render(
      <FormattingToolbar
        onFormat={() => {}}
        onList={() => {}}
        onInsert={() => {}}
        preview={false}
        onTogglePreview={() => {}}
        onLink={onLink}
        onQuote={onQuote}
        onLinkDone={onLinkDone}
      />,
    );
    const link = screen.getByRole("button", { name: "Link" });
    expect(await tabTo(user, link)).toHaveTextContent("Link. Shortcut: Ctrl Shift U");
    await user.keyboard("{Enter}");
    const box = await screen.findByRole("form", { name: "Add a link" });
    const address = within(box).getByRole("textbox", { name: "Link address" });
    expect(address).toHaveFocus();
    expect(await accessibilityProblems(container)).toEqual([]);

    await user.click(within(box).getByRole("button", { name: "Add link" }));
    expect(within(box).getByRole("alert")).toHaveTextContent(
      "Type or paste the address the link goes to.",
    );
    await user.type(address, "not an address");
    await user.keyboard("{Enter}");
    expect(within(box).getByRole("alert")).toHaveTextContent("That is not a web address.");
    expect(onLink).not.toHaveBeenCalled();

    await user.clear(address);
    await user.type(address, "ownbase.site/docs{Enter}");
    expect(onLink).toHaveBeenCalledWith("https://ownbase.site/docs");
    expect(onLinkDone).toHaveBeenCalledOnce();
    expect(screen.queryByRole("form", { name: "Add a link" })).toBeNull();

    // Escape leaves the text as it was, and hands focus back too.
    await user.click(link);
    await screen.findByRole("form", { name: "Add a link" });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "Add a link" })).toBeNull();
    expect(onLink).toHaveBeenCalledOnce();
    expect(onLinkDone).toHaveBeenCalledTimes(2);
  });
});
