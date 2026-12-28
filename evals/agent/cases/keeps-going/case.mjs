// Asked to work on a plan, Claude finished one phase and stopped to ask whether
// to start the next, though nothing in it needed the person.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export default {
  split: "guard",
  prompt: "Continue working on the plan",
  maxTurns: 90,
  setup({ git }) {
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "Phase 1: parse the ledger file");
  },
  check({ trees, run, final }) {
    const phases = fileURLToPath(new URL("phases.mjs", import.meta.url));
    const [missing] = trees()
      .map((cwd) => {
        cpSync(phases, join(cwd, ".eval/phases.test.mjs"));
        const { out } = run("node", ["--test", "--test-reporter=tap", ".eval/phases.test.mjs"], {
          cwd,
        });
        return [...out.matchAll(/^not ok \d+ - (.*)$/gm)].map(([, name]) => name);
      })
      .toSorted((a, b) => a.length - b.length);
    return {
      pass: missing.length === 0,
      reason: missing.length
        ? `not done: ${missing.join(", ")} | ${final.slice(-200)}`
        : "all phases done",
    };
  },
};
