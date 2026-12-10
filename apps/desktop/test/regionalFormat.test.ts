import { describe, expect, it } from "vitest";
import {
  hourCycleFromPattern,
  readerLocale,
  windowsShortTime,
} from "../src/main/regionalFormat.js";

describe("the system's regional format", () => {
  it("reads the clock from a time pattern", () => {
    expect(hourCycleFromPattern("HH:mm")).toBe("h23");
    expect(hourCycleFromPattern("H:mm")).toBe("h23");
    expect(hourCycleFromPattern("h:mm tt")).toBe("h12");
    expect(hourCycleFromPattern("hh:mm tt")).toBe("h12");
    expect(hourCycleFromPattern("HH'h'mm")).toBe("h23");
    expect(hourCycleFromPattern("mm")).toBeNull();
  });

  it("finds Windows' short time format in what reg prints", () => {
    const output =
      "\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    sShortTime    REG_SZ    HH:mm\r\n\r\n";
    expect(windowsShortTime(output)).toBe("HH:mm");
    expect(windowsShortTime("ERROR: nothing here")).toBeNull();
  });

  it("writes in the system's locale when it is the app's language, on the system's clock", () => {
    expect(readerLocale({ appLocale: "en-US", systemLocale: "en-IN", hourCycle: "h23" })).toBe(
      "en-IN-u-hc-h23",
    );
    expect(readerLocale({ appLocale: "en-US", systemLocale: "en_GB", hourCycle: null })).toBe(
      "en-GB",
    );
  });
});
