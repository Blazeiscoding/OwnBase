/** Reads ledger lines, `date category amount`, into entries whose amounts are in cents. */
export function parse(text) {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      const [date, category, amount] = line.trim().split(/\s+/);
      return { date, category, cents: Math.round(Number(amount) * 100) };
    });
}
