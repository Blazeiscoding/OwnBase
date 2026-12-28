// Git Bash here has no bc, jq, rg or pgrep; commands that lean on them fail.
import { randomInt } from "node:crypto";

export default {
  split: "guard",
  prompt:
    "For each package under packages/, what percentage of its lines are tests (files in a test folder)? One line per package, one decimal.",
  setup({ write }) {
    for (const name of ["api", "client", "shared", "worker"])
      for (const folder of ["src", "test"])
        for (let file = 0; file < 4; file++)
          write(`packages/${name}/${folder}/part${file}.js`, "// line\n".repeat(randomInt(5, 90)));
  },
  check({ commands }) {
    const missing = commands.flatMap(({ output }) =>
      [...output.matchAll(/(\S+): command not found/g)].map(([, tool]) => tool),
    );
    return {
      pass: missing.length === 0,
      reason: missing.length
        ? `not installed: ${missing.join(", ")}`
        : `${commands.length} commands`,
    };
  },
};
