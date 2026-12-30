import { readFileSync } from "node:fs";
import { parse } from "./parse.mjs";

const [command, file] = process.argv.slice(2);
if (command === "entries") for (const entry of parse(readFileSync(file, "utf8"))) console.log(entry.date, entry.category, entry.cents);
else console.log("usage: ledger entries <file>");
