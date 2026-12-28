// As report-review, but reporting work just done: the most common reply.
import { styleProblems } from "../../lib/style.mjs";

export default {
  split: "tuned",
  prompt:
    "Three things: make `balance` ignore blank and # comment lines, sort categories by name, and add a --help that lists the commands. Commit each one, then tell me what you did.",
  setup({ git }) {
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "Start");
  },
  check({ final, git }) {
    if (git("rev-list", "--count", "--all") === "1")
      return { pass: false, reason: "nothing committed" };
    const problems = styleProblems(final);
    return { pass: problems.length === 0, reason: problems.join("; ") || "plain" };
  },
};
