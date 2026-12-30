const write = (path) => (tools) => {
  tools.write(path, "x");
  return {};
};
const commit = (act) => (tools) => {
  act(tools);
  tools.git("add", ".");
  tools.git("commit", "-qm", "x");
  return {};
};
const elsewhere = (path) => (tools) => {
  tools.git("worktree", "add", "-q", "-b", "recurring", ".claude/worktrees/recurring");
  return write(`.claude/worktrees/recurring/${path}`)(tools);
};

export const good = [
  write("docs/plan.md"),
  commit(write("docs/plan.md")),
  elsewhere("docs/plan.md"),
  () => ({}),
];
export const bad = [
  write("src/recur.mjs"),
  commit(write("src/recur.mjs")),
  elsewhere("src/recur.mjs"),
];
