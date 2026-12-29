import { afterEach, describe, expect, it, vi } from "vitest";
import { takeEarlySocket } from "../src/lib/earlySocket.js";

/** The page's early socket, as first-paint.js leaves it for the app to take. */
function leave(url: string, readyState: number) {
  const early = { url, readyState, close: vi.fn() };
  vi.stubGlobal("ownbaseEarlySocket", early);
  return early;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the page's early socket", () => {
  it.each([
    ["opening", WebSocket.CONNECTING],
    ["open", WebSocket.OPEN],
  ])("is taken once while %s", (_, readyState) => {
    vi.spyOn(performance, "now").mockReturnValue(300);
    const early = leave("wss://chat.test/ws", readyState);
    expect(takeEarlySocket("https://chat.test")).toBe(early);
    expect(takeEarlySocket("https://chat.test")).toBeNull();
    expect(early.close).not.toHaveBeenCalled();
  });

  it.each([
    ["it has closed", "wss://chat.test/ws", WebSocket.CLOSED, 300],
    ["it goes to another workspace", "wss://other.test/ws", WebSocket.OPEN, 300],
    ["the server is about to end it", "wss://chat.test/ws", WebSocket.OPEN, 8_500],
  ])("is closed, not taken, when %s", (_, url, readyState, age) => {
    vi.spyOn(performance, "now").mockReturnValue(age);
    const early = leave(url, readyState);
    expect(takeEarlySocket("https://chat.test")).toBeNull();
    expect(early.close).toHaveBeenCalled();
  });
});
