import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useRovingMessages } from "../src/lib/useRovingMessages.js";

/** A message the way the timeline draws one: a Tab stop with controls inside. */
function Message(props: { from: string; editing?: boolean }) {
  return (
    <div role="article" aria-label={`Message from ${props.from}`} tabIndex={0}>
      <button>{props.from}</button>
      {props.editing ? (
        <textarea
          aria-label="Edit message"
          onKeyDown={(e) => {
            if (e.key === "Escape") e.preventDefault();
          }}
        />
      ) : (
        <div className="message-toolbar">
          <button aria-label="Reply in thread" />
        </div>
      )}
    </div>
  );
}

function List(props: { from: string[]; editing?: string }) {
  const list = useRef<HTMLDivElement>(null);
  const roving = useRovingMessages(list);
  return (
    <>
      <div role="presentation" ref={list} onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
        {props.from.map((from) => (
          <Message key={from} from={from} editing={from === props.editing} />
        ))}
      </div>
      <textarea aria-label="Message #general" />
    </>
  );
}

const message = (from: string) => screen.getByRole("article", { name: `Message from ${from}` });
/** What Tab would stop on, in order. */
const tabStops = () =>
  [...document.querySelectorAll<HTMLElement>("button, textarea, [tabindex]")]
    .filter((element) => element.tabIndex >= 0)
    .map((element) => element.getAttribute("aria-label") ?? element.textContent);

describe("a list of messages", () => {
  it("is one Tab stop, the newest message, with only that message's controls", async () => {
    render(<List from={["Ana", "Ben", "Cy"]} />);
    expect(tabStops()).toEqual(["Message from Cy", "Cy", "Reply in thread", "Message #general"]);
    const user = userEvent.setup();
    await user.tab();
    expect(message("Cy")).toHaveFocus();
  });

  it("moves between messages with the arrow keys, Home and End, and follows the move", async () => {
    render(<List from={["Ana", "Ben", "Cy"]} />);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard("{ArrowUp}");
    expect(message("Ben")).toHaveFocus();
    expect(tabStops()).toEqual(["Message from Ben", "Ben", "Reply in thread", "Message #general"]);
    await user.keyboard("{Home}");
    expect(message("Ana")).toHaveFocus();
    // Nothing above the first.
    await user.keyboard("{ArrowUp}");
    expect(message("Ana")).toHaveFocus();
    await user.keyboard("{End}");
    expect(message("Cy")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(message("Cy")).toHaveFocus();
  });

  it("goes into a message's actions with Enter, and back out with Escape", async () => {
    render(<List from={["Ana", "Ben"]} />);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(within(message("Ben")).getByRole("button", { name: "Reply in thread" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(message("Ben")).toHaveFocus();
  });
});

/** Draws the list again and waits for its observer, which sees the change after React does. */
const changed = (draw: () => void) => act(async () => draw());

describe("a list of messages as it changes", () => {
  it("moves the Tab stop to a new newest message until somebody has been in the list", async () => {
    const { rerender } = render(<List from={["Ana", "Ben"]} />);
    await changed(() => rerender(<List from={["Ana", "Ben", "Cy"]} />));
    expect(tabStops()).toEqual(["Message from Cy", "Cy", "Reply in thread", "Message #general"]);
    expect(within(message("Ben")).getByRole("button", { name: "Ben" }).tabIndex).toBe(-1);
  });

  it("keeps the message somebody moved to, and leaves new ones out of the Tab order", async () => {
    const { rerender } = render(<List from={["Ana", "Ben"]} />);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard("{ArrowUp}");
    await changed(() => rerender(<List from={["Ana", "Ben", "Cy"]} />));
    expect(tabStops()).toEqual(["Message from Ana", "Ana", "Reply in thread", "Message #general"]);
  });

  it("takes controls that appear in another message out of the Tab order, and keeps them in the current one", async () => {
    const { rerender } = render(<List from={["Ana", "Ben"]} />);
    // Editing swaps the toolbar for a text box inside the message.
    await changed(() => rerender(<List from={["Ana", "Ben"]} editing="Ana" />));
    expect(within(message("Ana")).getByRole("textbox").tabIndex).toBe(-1);
    await changed(() => rerender(<List from={["Ana", "Ben"]} editing="Ben" />));
    expect(tabStops()).toEqual(["Message from Ben", "Ben", "Edit message", "Message #general"]);
    expect(within(message("Ana")).getByRole("button", { name: "Reply in thread" }).tabIndex).toBe(
      -1,
    );
  });

  it("gives the Tab stop to the newest when the current message goes", async () => {
    const { rerender } = render(<List from={["Ana", "Ben", "Cy"]} />);
    const user = userEvent.setup();
    await user.tab();
    await user.keyboard("{ArrowUp}");
    await changed(() => rerender(<List from={["Ana", "Cy"]} />));
    expect(tabStops()).toEqual(["Message from Cy", "Cy", "Reply in thread", "Message #general"]);
  });
});
