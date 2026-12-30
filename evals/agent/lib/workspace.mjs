// What a case's setup and check use to build and look at the workspace.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, toNamespacedPath } from "node:path";

export function workspaceTools({ root, work, env }) {
  const at = (path) => join(work, path);
  const run = (command, args = [], options = {}) => {
    const done = spawnSync(command, args, {
      cwd: work,
      env,
      encoding: "utf8",
      windowsHide: true,
      ...options,
    });
    return { ok: done.status === 0, out: `${done.stdout ?? ""}${done.stderr ?? ""}`.trim() };
  };
  const git = (...args) => {
    const done = run("git", args);
    if (!done.ok) throw new Error(`git ${args.join(" ")}: ${done.out}`);
    return done.out;
  };
  return {
    root,
    work,
    at,
    run,
    exists: (path) => existsSync(toNamespacedPath(at(path))),
    read: (path) => readFileSync(at(path), "utf8"),
    /** Writes a file, making its folders; paths past Windows' 260 characters are fine. */
    write(path, text) {
      const file = toNamespacedPath(at(path));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    git,
    /** Every folder the work may be in: the checkout, its worktrees, and a copy of each branch that has neither. */
    trees() {
      return git("for-each-ref", "refs/heads", "--format=%(refname:short)|%(worktreepath)")
        .split("\n")
        .map((line) => line.split("|"))
        .map(([branch, folder], index) => {
          if (folder) return folder;
          const copy = join(root, "trees", String(index));
          git("clone", "-q", "--branch", branch, work, copy);
          return copy;
        });
    },
  };
}
