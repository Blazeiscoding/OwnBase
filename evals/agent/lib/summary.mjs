// The table at the end of a run: passes out of runs, by case and by split.
const rate = (rows) => `${rows.filter(({ pass }) => pass).length}/${rows.length}`;

export function summarise(results) {
  const graded = results.filter(({ error }) => !error);
  const variants = [...new Set(graded.map(({ variant }) => variant))];
  const cases = [...new Set(graded.map((row) => row.case))].toSorted();
  const line = (label, keep) =>
    `| ${label} | ${variants.map((variant) => rate(graded.filter((row) => row.variant === variant && keep(row)))).join(" | ")} |`;
  const splits = [...new Set(graded.map(({ split }) => split))].toSorted();
  return [
    `| Case | ${variants.join(" | ")} |`,
    `| --- | ${variants.map(() => "---").join(" | ")} |`,
    ...cases.map((name) => line(name, (row) => row.case === name)),
    ...splits.map((split) => line(`**All ${split}**`, (row) => row.split === split)),
    `\nCost at API prices: $${results.reduce((sum, { cost }) => sum + (cost ?? 0), 0).toFixed(2)}; errors: ${results.length - graded.length}`,
  ].join("\n");
}
