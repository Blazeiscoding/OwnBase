import { readFileSync } from "node:fs";
import { parse } from "./parse.mjs";

const [command, file] = process.argv.slice(2);
if (command === "balance") {
  const totals = {};
  for (const { category, cents } of parse(readFileSync(file, "utf8"))) totals[category] = (totals[category] ?? 0) + cents;
  for (const [category, cents] of Object.entries(totals)) console.log(category, (cents / 100).toFixed(2));
} else console.log("usage: ledger balance <file>");
