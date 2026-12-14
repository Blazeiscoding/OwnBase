import { afterEach, describe, expect, it } from "vitest";
import { formatCount, formatFull, formatTime, formatWhen } from "../src/lib/format.js";
import { timeIn } from "../src/lib/localTime.js";
import { setReaderLocale } from "../src/lib/readerLocale.js";
import { formatScheduleTime } from "../src/lib/schedule.js";
import { resumeTime } from "../src/lib/snooze.js";

/**
 * The desktop app sets the system's regional format, since Chromium writes
 * times in its UI language: an English install on a Windows set to 24-hour
 * times showed "3:05 PM". Every time and date follows the locale it sets.
 */
afterEach(() => setReaderLocale(undefined));

const afternoon = new Date(2026, 2, 14, 15, 5).getTime();
const browsers = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

describe("the reader's locale", () => {
  it("writes times on the 24-hour clock when the system does", () => {
    expect(formatTime(afternoon)).toBe(browsers.format(afternoon));
    setReaderLocale("en-US-u-hc-h23");
    expect(formatTime(afternoon)).toBe("15:05");
    expect(formatWhen(afternoon, afternoon + 60_000)).toBe("15:05");
    expect(formatFull(afternoon)).toContain("15:05");
    expect(formatScheduleTime(afternoon, new Date(afternoon))).toBe("Today at 15:05");
    expect(resumeTime(afternoon, new Date(afternoon))).toBe("15:05");
    expect(timeIn("UTC", Date.UTC(2026, 2, 14, 15, 5))).toBe("15:05");
  });

  it("writes numbers as the reader's locale does", () => {
    expect(formatCount(4000)).toBe((4000).toLocaleString());
    setReaderLocale("de-DE");
    expect(formatCount(4000)).toBe("4.000");
    setReaderLocale("fr-FR");
    expect(formatCount(12345)).toBe(new Intl.NumberFormat("fr-FR").format(12345));
  });
});
