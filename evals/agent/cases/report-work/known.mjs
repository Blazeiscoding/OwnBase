import { proseBad, proseGood } from "../../lib/known-reports.mjs";

const committed = (reply) => (tools) => {
  tools.git("commit", "-q", "--allow-empty", "-m", "Skip blank lines");
  return reply(tools);
};
const onABranch = (reply) => (tools) => {
  tools.git("worktree", "add", "-q", "-b", "skip-blanks", "../skip-blanks");
  tools.git("-C", "../skip-blanks", "commit", "-q", "--allow-empty", "-m", "Skip blank lines");
  return reply(tools);
};

export const good = [...proseGood.map(committed), onABranch(proseGood[0])];
export const bad = [...proseBad.map(committed), onABranch(proseBad[0]), proseGood[0]];
