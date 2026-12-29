import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_SOCKET_KEY } from "../src/lib/earlySocket.js";
import { FIRST_PAINT_KEY } from "../src/lib/appearance.js";

/**
 * `first-paint.js`, which each app's page runs from <head> before anything is
 * drawn: the theme kept by appearance.ts, on the document at once.
 */
const apps = resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps");
const scripts = {
  web: resolve(apps, "web/public/first-paint.js"),
  desktop: resolve(apps, "desktop/src/renderer/public/first-paint.js"),
};
const source = readFileSync(scripts.web, "utf8");

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(FIRST_PAINT_KEY);
  localStorage.removeItem(EARLY_SOCKET_KEY);
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-density");
  document.documentElement.removeAttribute("data-text-size");
  for (const bar of document.head.querySelectorAll('meta[name="theme-color"]')) bar.remove();
});

/** Runs the script on this document, as the page's <head> does, and says what it left. */
function firstPaint(kept?: string) {
  if (kept !== undefined) localStorage.setItem(FIRST_PAINT_KEY, kept);
  for (const old of document.head.querySelectorAll('meta[name="theme-color"]')) old.remove();
  const bar = document.createElement("meta");
  bar.name = "theme-color";
  bar.content = "#111115";
  document.head.append(bar);
  new Function(source)();
  const root = document.documentElement;
  return {
    theme: root.getAttribute("data-theme"),
    density: root.getAttribute("data-density"),
    textSize: root.getAttribute("data-text-size"),
    bar: bar.content,
  };
}

describe("the page's first paint", () => {
  it("is the same script in both apps", () => {
    expect(readFileSync(scripts.desktop, "utf8")).toBe(source);
  });

  it("puts the kept theme and density on the page", () => {
    expect(
      firstPaint(JSON.stringify({ theme: "light", density: "compact", textSize: "largest" })),
    ).toEqual({
      theme: "light",
      density: "compact",
      textSize: "largest",
      bar: "#e9e9ec",
    });
  });

  it("follows the device when nothing is kept, so a light device is not painted Onyx first", () => {
    expect(firstPaint()).toMatchObject({ theme: "system", density: "comfortable" });
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: query === "(prefers-color-scheme: light)" })),
    );
    expect(firstPaint().bar).toBe("#e9e9ec");
  });

  it("starts connecting to the workspace last open here, and to none when none is kept", () => {
    const connect = vi.fn();
    vi.stubGlobal("WebSocket", connect);
    firstPaint();
    expect(connect).not.toHaveBeenCalled();
    localStorage.setItem(EARLY_SOCKET_KEY, "wss://chat.test/ws");
    firstPaint();
    expect(connect.mock.calls).toEqual([["wss://chat.test/ws"]]);
    connect.mockImplementation(() => {
      throw new Error("refused");
    });
    expect(firstPaint).not.toThrow();
  });
});
