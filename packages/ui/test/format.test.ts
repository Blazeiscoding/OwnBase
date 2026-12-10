import { describe, expect, it } from "vitest";
import { formatWhen } from "../src/lib/format.js";

/**
 * One rule for when something happened, in every list (UX-05): the time
 * today, "Yesterday" and the time, the weekday within the week, then the date,
 * with the year only when it is another one. The expectations are built from
 * the same locale's formatters, so they hold wherever the tests run.
 */
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dateWithYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

// Thursday 15 October 2026, 10:30 in the reader's own zone.
const now = new Date(2026, 9, 15, 10, 30).getTime();
const at = (day: number, hour: number, minute = 0, month = 9, year = 2026) =>
  new Date(year, month, day, hour, minute).getTime();

describe("formatWhen", () => {
  it("says only the time for earlier today, from midnight on", () => {
    expect(formatWhen(at(15, 9, 5), now)).toBe(time.format(at(15, 9, 5)));
    expect(formatWhen(at(15, 0, 0), now)).toBe(time.format(at(15, 0, 0)));
  });

  it("says the date for older days this year, and the year before this one", () => {
    const lastThursday = at(8, 23, 0);
    expect(formatWhen(lastThursday, now)).toBe(date.format(lastThursday));
    const lastYear = at(3, 12, 0, 9, 2025);
    expect(formatWhen(lastYear, now)).toBe(dateWithYear.format(lastYear));
  });

  it("counts days on the calendar across a clock change, not in 24-hour steps", () => {
    // Each test file has a process of its own, and this one puts the zone back.
    const zone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // US clocks went back an hour on Sunday 1 November 2026: that day was 25 hours long.
      const mondayMorning = new Date(2026, 10, 2, 0, 30).getTime();
      const sundayMorning = new Date(2026, 10, 1, 0, 30).getTime();
      expect(formatWhen(sundayMorning, mondayMorning)).toMatch(/^Yesterday /);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
