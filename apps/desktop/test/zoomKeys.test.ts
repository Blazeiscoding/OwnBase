import { describe, expect, it } from "vitest";
import {
  ZOOM_LIMITS,
  nextZoomLevel,
  wheelZoomStep,
  zoomStep,
  type KeyInput,
} from "../src/main/zoomKeys.js";

const key = (key: string, code: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  type: "keyDown",
  key,
  code,
  control: true,
  meta: false,
  alt: false,
  ...mods,
});

describe("Ctrl and the mouse wheel", () => {
  it("zoom by the same steps as the keys, as Electron reports the wheel turned", () => {
    expect(wheelZoomStep("in")).toBe("in");
    expect(wheelZoomStep("out")).toBe("out");
    expect(wheelZoomStep("sideways")).toBeNull();
    expect(nextZoomLevel(0, wheelZoomStep("in")!)).toBe(nextZoomLevel(0, "in"));
  });
});

describe("zoom keys", () => {
  it("zoom in for Ctrl and =, with or without Shift, and the number pad's +", () => {
    expect(zoomStep(key("=", "Equal"), "win32")).toBe("in");
    expect(zoomStep(key("+", "Equal"), "win32")).toBe("in");
    expect(zoomStep(key("+", "NumpadAdd"), "linux")).toBe("in");
  });

  it("step 20% at a time, within a browser's limits", () => {
    expect(nextZoomLevel(0, "in")).toBe(0.5);
    expect(nextZoomLevel(0.5, "out")).toBe(0);
    expect(nextZoomLevel(2, "reset")).toBe(0);
    expect(nextZoomLevel(ZOOM_LIMITS.max, "in")).toBe(ZOOM_LIMITS.max);
    expect(nextZoomLevel(ZOOM_LIMITS.min, "out")).toBe(ZOOM_LIMITS.min);
  });
});
