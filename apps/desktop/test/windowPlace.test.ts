import { describe, expect, it } from "vitest";
import { placeToOpen, placeToSave } from "../src/main/windowPlace.js";

const main = { x: 0, y: 0, width: 1920, height: 1040 };

describe("where the window opens", () => {
  it("opens where it was left, at the size it had", () => {
    const saved = placeToSave({ x: 100, y: 80, width: 1000, height: 700 }, false);
    expect(placeToOpen(saved, [main])).toEqual({
      bounds: { x: 100, y: 80, width: 1000, height: 700 },
      maximized: false,
    });
  });

  it("opens centred on the main screen when its screen is gone", () => {
    const saved = placeToSave({ x: 2000, y: 50, width: 1200, height: 900 }, false);
    expect(placeToOpen(saved, [main])).toEqual({
      bounds: { width: 1200, height: 900 },
      maximized: false,
    });
  });

  it("is pulled back onto the screen its title bar is on, and shrunk to fit it", () => {
    const saved = placeToSave({ x: 1700, y: -10, width: 2400, height: 1300 }, false);
    expect(placeToOpen(saved, [main])).toEqual({
      bounds: { x: 0, y: 0, width: 1920, height: 1040 },
      maximized: false,
    });
  });
});
