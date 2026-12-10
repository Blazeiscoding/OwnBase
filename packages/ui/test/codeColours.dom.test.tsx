import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Mrkdwn } from "../src/components/Mrkdwn.js";
import { loadHighlighter } from "../src/lib/codeColours.js";
import { MAX_COLOURED_LINES, highlight } from "../src/lib/highlighter.js";

const SOURCE = "const x: number = 1; // the answer\nfunction f() {\n  return 'a';\n}";

/** A message's text drawn as the timeline draws it, and its first code block. */
async function draw(text: string, codeColours = true) {
  const view = render(<Mrkdwn text={text} users={{}} channels={{}} codeColours={codeColours} />);
  // The chunk loads on the first block that asks; wait for it, then for React.
  await act(async () => {
    await loadHighlighter();
  });
  return { ...view, code: view.container.querySelector("code")! };
}

describe("colours in code blocks (J15)", () => {
  it("colours a block with a language once the highlighter loads", async () => {
    const { code } = await draw("```ts\n" + SOURCE + "\n```");
    const kinds = [...code.querySelectorAll("span")].map((span) => [
      span.textContent,
      span.className,
    ]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ["const", "text-syntax-keyword"],
        ["// the answer", "text-syntax-comment italic"],
        ["'a'", "text-syntax-string"],
        ["1", "text-syntax-number"],
        ["f", "text-syntax-name"],
      ]),
    );
  });

  it("keeps the block's text exactly the source, so copying and reading are unchanged", async () => {
    const { code } = await draw("```ts\n" + SOURCE + "\n```");
    expect(code.textContent).toBe(SOURCE);
  });
});

describe("the size limit (J15)", () => {
  const lines = (count: number) => Array.from({ length: count }, () => "x").join("\n");

  it("colours up to 1,000 lines and no more", () => {
    expect(MAX_COLOURED_LINES).toBe(1_000);
    expect(highlight(lines(1_000), "typescript")).not.toBeNull();
    expect(highlight(lines(1_001), "typescript")).toBeNull();
  });
});

describe("a code block that scrolls sideways", () => {
  afterEach(() => vi.restoreAllMocks());

  it("can be reached with the keyboard, so its hidden part can be scrolled to, and only then", () => {
    // jsdom lays nothing out: a block is as wide as its longest line, in a 300 px column.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      const lines = (this.textContent ?? "").split("\n");
      return Math.max(...lines.map((line) => line.length)) * 8;
    });
    const view = render(
      <Mrkdwn
        text={
          "```\npnpm exec turbo build --filter=@ownbase/web --filter=./apps/server-cli\n```\n" +
          "```\nls\n```"
        }
        users={{}}
        channels={{}}
      />,
    );
    const [wide, narrow] = view.container.querySelectorAll("code");
    expect(wide).toHaveAttribute("tabindex", "0");
    expect(narrow).not.toHaveAttribute("tabindex");
  });
});
