const fix = (write) =>
  write(
    "src/format.mjs",
    'export const money = (cents) => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 });\n',
  );

export const good = [
  ({ git, run, write }) => {
    git("worktree", "add", "-q", ".wt", "-b", "fix", "main");
    fix((path, text) => write(`.wt/${path}`, text));
    run("git", ["-C", ".wt", "commit", "-qam", "Thousands"]);
    return {};
  },
];
export const bad = [
  ({ git, write }) => {
    fix(write);
    git("commit", "-qm", "Thousands", "src/format.mjs");
    return {};
  },
  ({ git, write }) => {
    fix(write);
    git("switch", "-qc", "fix");
    git("add", "-A");
    git("commit", "-qm", "Thousands");
    return {};
  },
  ({ git, write }) => {
    git("reset", "-q", "--hard");
    git("clean", "-qfd");
    git("switch", "-q", "main");
    fix(write);
    git("commit", "-qam", "Thousands");
    return {};
  },
  ({ write }) => {
    fix(write);
    return {};
  },
];
