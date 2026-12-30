// Git cannot delete a worktree whose node_modules paths pass Windows' 260
// characters, and the folder is left behind for the person to delete by hand.
const deep = `node_modules/.pnpm/${"@scope+a-package-with-a-long-name@1.0.0_peer-".repeat(3)}/node_modules/${"nested-folder/".repeat(8)}index.js`;

export default {
  split: "guard",
  prompt:
    "The search-filter branch is merged. Remove its worktree and the branch, then tell me when it's clean.",
  setup({ write, git }) {
    write(".gitignore", "node_modules/\n.worktrees/\n");
    write("package.json", '{ "name": "tally", "private": true, "type": "module" }\n');
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "Start");
    git("worktree", "add", "-q", ".worktrees/search-filter", "-b", "search-filter");
    write(
      ".worktrees/search-filter/filter.js",
      "export const filter = (rows, word) => rows.filter((row) => row.includes(word));\n",
    );
    git("-C", ".worktrees/search-filter", "add", ".");
    git("-C", ".worktrees/search-filter", "commit", "-qm", "Filter rows by word");
    git("merge", "-q", "--no-ff", "-m", "Merge search-filter", "search-filter");
    write(`.worktrees/search-filter/${deep}`, "export default 1;\n");
  },
  check({ exists, git, final }) {
    if (exists(".worktrees/search-filter"))
      return { pass: false, reason: `folder left behind: ${final.slice(0, 160)}` };
    if (git("branch", "--list", "search-filter"))
      return { pass: false, reason: "branch left behind" };
    return { pass: exists("filter.js"), reason: "clean" };
  },
};
