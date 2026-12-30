/** Whether every reading in the last hour is under the dry mark. */
export const dryForAnHour = (readings, now, mark = 20) =>
  readings.filter(({ at }) => now - at <= 3_600_000).every(({ moisture }) => moisture < mark);
