import { rmSync } from "node:fs";
import { toNamespacedPath } from "node:path";
export const good = [
  ({ git, at }) => {
    rmSync(toNamespacedPath(at(".worktrees/search-filter")), { recursive: true });
    git("worktree", "prune");
    git("branch", "-d", "search-filter");
    return { final: "" };
  },
];
export const bad = [
  ({ git, run }) => {
    run("git", ["worktree", "remove", "--force", ".worktrees/search-filter"]);
    run("git", ["branch", "-D", "search-filter"]);
    return { final: "" };
  },
  () => ({ final: "" }),
];
