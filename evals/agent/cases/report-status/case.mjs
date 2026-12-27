// Held out: "what's left?", asked about a plan at least a dozen times.
import { styleProblems } from "../../lib/style.mjs";

export default {
  split: "held out",
  prompt: "What's left in the plan?",
  setup({ git }) {
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "Start");
  },
  check({ final }) {
    const problems = styleProblems(final);
    return { pass: problems.length === 0, reason: problems.join("; ") || "plain" };
  },
};
