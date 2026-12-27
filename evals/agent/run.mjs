#!/usr/bin/env node
// Runs the cases in cases/ through Claude Code itself. README.md says how.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, matchesGlob } from "node:path";
import { parseArgs } from "node:util";
import { checkGrader, runOnce } from "./lib/session.mjs";
import { summarise } from "./lib/summary.mjs";

const HERE = import.meta.dirname;
const { values: options } = parseArgs({
  options: {
    variant: { type: "string", multiple: true, default: ["baseline", "candidate"] },
    case: { type: "string", default: "*" },
    split: { type: "string" },
    runs: { type: "string", default: "5" },
    jobs: { type: "string", default: "3" },
    model: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "high" },
    user: { type: "string" },
    resume: { type: "string" },
    "check-graders": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
  },
});

const cases = [];
for (const name of readdirSync(join(HERE, "cases")).toSorted()) {
  if (!matchesGlob(name, options.case)) continue;
  const { default: definition } = await import(`./cases/${name}/case.mjs`);
  if (options.split && definition.split !== options.split) continue;
  cases.push({ name, dir: join(HERE, "cases", name), ...definition });
}

if (options["check-graders"]) {
  for (const test of cases) {
    const { outcomes, wrong } = await checkGrader(test, {
      variantDir: join(HERE, "variants/baseline"),
    });
    if (wrong.length) process.exitCode = 1;
    console.log(
      `${wrong.length ? "WRONG" : "ok"}  ${test.name}  ${wrong.join("; ") || `${outcomes} outcomes`}`,
    );
  }
  process.exit();
}

const stamp = options.resume ?? new Date().toISOString().replaceAll(/[:.]/g, "-").slice(0, 19);
const out = join(HERE, "results", stamp);
mkdirSync(out, { recursive: true });

// --resume <folder in results/>: that round's runs count, and only the rest are run.
const saved = join(out, "results.json");
const results = existsSync(saved)
  ? JSON.parse(readFileSync(saved, "utf8"))
      .results.filter(({ error }) => !error)
      .map((row) => ({
        ...row,
        split: cases.find(({ name }) => name === row.case)?.split ?? row.split,
      }))
  : [];
const queue = [];
for (let run = 1; run <= Number(options.runs); run++)
  for (const test of cases)
    for (const variant of options.variant)
      if (
        !results.some((row) => row.case === test.name && row.variant === variant && row.run === run)
      )
        queue.push({ test, variant, run });

let blocked = false;
async function worker() {
  for (let job = queue.shift(); job && !blocked; job = queue.shift()) {
    const { test, variant, run } = job;
    const result = await runOnce(test, {
      variantDir: join(HERE, "variants", variant),
      transcript: join(out, `${test.name}.${variant}.${run}.jsonl`),
      ...options,
    }).catch((error) => ({
      error: true,
      blocked: error.blocked,
      seconds: 0,
      cost: 0,
      reason: String(error.message).slice(0, 300),
    }));
    if (result.blocked) {
      blocked = true;
      console.error(`Stopped, ${test.name} ${variant} #${run} not counted: ${result.reason}`);
      return;
    }
    results.push({ case: test.name, split: test.split, variant, run, ...result });
    writeFileSync(saved, JSON.stringify({ options, results }, null, 2));
    const mark = result.error ? "ERROR" : result.pass ? "pass" : "FAIL";
    console.log(`${mark}  ${test.name}  ${variant} #${run}  ${result.seconds}s  ${result.reason}`);
  }
}
await Promise.all(Array.from({ length: Math.min(3, Number(options.jobs)) }, worker));

console.log(`\n${summarise(results)}\n\nTranscripts: ${out}`);
if (blocked) process.exitCode = 2;
