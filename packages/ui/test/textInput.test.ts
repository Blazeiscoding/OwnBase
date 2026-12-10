import { describe, expect, it } from "vitest";
import {
  caretToRestore,
  insideCodeBlock,
  isImeKey,
  linkOverSelection,
} from "../src/lib/textInput.js";

describe("a key that belongs to an input method", () => {
  it("is recognised from the standard flag", () => {
    expect(isImeKey({ isComposing: true })).toBe(true);
  });
});

describe("putting the caret back after a rewrite", () => {
  const pending = { start: 3, end: 3, text: "@alice " };

  it("restores the position it worked out", () => {
    expect(caretToRestore(pending, "@alice ")).toEqual({ start: 3, end: 3 });
  });

  it("gives up once the person has typed again", () => {
    // The gap between rewriting the field and moving the caret is where a fast
    // typist lands a keystroke, and completing a mention is exactly when
    // somebody is typing fast. Moving the caret anyway drags it backwards out
    // from under them and puts their next letters inside a finished word.
    expect(caretToRestore(pending, "@alice h")).toBeNull();
  });

  it("never points past the end of the text", () => {
    expect(caretToRestore({ start: 99, end: 99, text: "short" }, "short")).toEqual({
      start: 5,
      end: 5,
    });
    expect(caretToRestore({ start: -4, end: 2, text: "short" }, "short")).toEqual({
      start: 0,
      end: 2,
    });
  });
});

describe("a caret inside a code block (UX-04)", () => {
  const at = (text: string) => insideCodeBlock(text.replace("|", ""), text.indexOf("|"));

  it("is inside one opened and not yet closed, on its first line or a later one", () => {
    expect(at("```|")).toBe(true);
    expect(at("look:\n```\nconst x = 1|")).toBe(true);
    expect(at("```js\nline one\n|")).toBe(true);
  });
});

describe("a web address pasted over selected words", () => {
  const url = "https://example.com/docs";

  it("links them rather than replacing them, the caret after the link", () => {
    expect(linkOverSelection("read the docs please", 9, 13, ` ${url}\n`)).toEqual({
      text: `read the <${url}|docs> please`,
      caret: 9 + `<${url}|docs>`.length,
    });
  });
});
