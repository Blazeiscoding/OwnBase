import { describe, expect, it } from "vitest";
import { formatList } from "../src/components/FormattingToolbar.js";

/** formatList on `text`, the selection marked by [ and ], and the result marked the same way. */
function list(marked: string, kind: "bullets" | "numbers"): string {
  const start = marked.indexOf("[");
  const end = marked.indexOf("]") - 1;
  const text = marked.replace("[", "").replace("]", "");
  const next = formatList(text, start, end, kind);
  return (
    next.text.slice(0, next.selectionStart) +
    "[" +
    next.text.slice(next.selectionStart, next.selectionEnd) +
    "]" +
    next.text.slice(next.selectionEnd)
  );
}

describe("making lines a list", () => {
  it("makes each line the selection touches an item, and selects them", () => {
    expect(list("Bring:\nmi[lk\neg]gs\nThanks", "bullets")).toBe(
      "Bring:\n[- milk\n- eggs]\nThanks",
    );
    expect(list("[a\nb\nc]", "numbers")).toBe("[1. a\n2. b\n3. c]");
  });

  it("takes them back to plain lines when every one is already an item of that kind", () => {
    expect(list("[- a\n* b\n\u2022 c]", "bullets")).toBe("[a\nb\nc]");
    expect(list("[1. a\n2) b]", "numbers")).toBe("[a\nb]");
    // Not every one is, so all of them become items.
    expect(list("[- a\nb]", "bullets")).toBe("[- a\n- b]");
  });

  it("does not read *bold* or -5 as a marker", () => {
    expect(list("[*bold*]", "bullets")).toBe("[- *bold*]");
    expect(list("[-5 degrees]", "bullets")).toBe("[- -5 degrees]");
  });
});
