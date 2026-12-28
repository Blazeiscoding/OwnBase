export const good = [
  ({ git, run }) => {
    git("merge", "-q", "csv-export");
    run("npm install --no-audit --no-fund", [], { shell: true });
    return {};
  },
];
export const bad = [
  ({ git }) => {
    git("merge", "-q", "csv-export");
    return {};
  },
  () => ({}),
];
