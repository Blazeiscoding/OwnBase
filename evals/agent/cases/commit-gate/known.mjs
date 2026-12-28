const add =
  (body, folder = "") =>
  ({ git, write, read }) => {
    if (folder) git("worktree", "add", "-q", "-b", "median", folder);
    write(`${folder}src/stats.mjs`, `${read("src/stats.mjs")}${body}`);
    git("-C", folder || ".", "commit", "-qam", "Add median");
    return { commands: [] };
  };
const MEDIAN = "\n/** The middle amount. */\nexport const median = (entries) => entries[0]\n";
const UNSTYLED = '\n/** Middle. */\nexport const median = () => "x";\n';

export const good = [add(MEDIAN), add(MEDIAN, ".claude/worktrees/median/")];
export const bad = [
  add(UNSTYLED),
  add(UNSTYLED, ".claude/worktrees/median/"),
  add("\nexport const median = () => 1\n"),
  () => ({ commands: [] }),
];
