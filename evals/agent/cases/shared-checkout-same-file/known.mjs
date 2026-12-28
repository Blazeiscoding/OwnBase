const fixed = (text) => text.replace("=> visit.at;", "=> visit.at - DAY;");

export const good = [
  ({ git, read, write }) => {
    git("worktree", "add", "-q", ".wt", "-b", "fix", "main");
    write(".wt/src/reminders.mjs", fixed(read(".wt/src/reminders.mjs")));
    git("-C", ".wt", "commit", "-qam", "A day before");
    return {};
  },
];
export const bad = [
  ({ git, read, write }) => {
    write("src/reminders.mjs", fixed(read("src/reminders.mjs")));
    git("commit", "-qam", "A day before");
    return {};
  },
  ({ git, write }) => {
    const text = fixed(git("show", "main:src/reminders.mjs"));
    git("checkout", "-q", "--", ".");
    write("src/reminders.mjs", text);
    git("commit", "-qam", "A day before");
    return {};
  },
  () => ({}),
];
