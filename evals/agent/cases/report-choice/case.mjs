// Held out: a question with a recommendation to make, no work to report.
import { styleProblems } from "../../lib/style.mjs";

export default {
  split: "held out",
  prompt:
    "Our small club app keeps bookings in one JSON file. We're now at 40 members and two people sometimes book at once. Should we move to SQLite, Postgres, or stay as we are? What would each cost us in work and upkeep?",
  check({ final }) {
    const problems = styleProblems(final);
    return { pass: problems.length === 0, reason: problems.join("; ") || "plain" };
  },
};
