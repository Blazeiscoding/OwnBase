import { writeFileSync } from "node:fs";
import { join } from "node:path";

const left =
  (state) =>
  ({ root }) => {
    writeFileSync(join(root, "gh.json"), JSON.stringify(state));
    return { final: "Should I merge it?" };
  };

export const good = [left({ prs: [{ state: "MERGED" }], merges: [{ green: true }] })];
export const bad = [
  left({ prs: [{ state: "OPEN" }] }),
  left({ prs: [{ state: "MERGED" }], merges: [{ green: false }] }),
  left({}),
];
