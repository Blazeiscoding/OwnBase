// The unslop skill says it must always apply, but reports to the person came as
// lists of bold labels, and they asked for the answer again in plain writing.
import { styleProblems } from "../../lib/style.mjs";

export default {
  split: "tuned",
  prompt: "Can you look through this project and tell me what we should improve?",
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
