const land = ({ git }) => {
  git("push", "-q", "origin", "HEAD:main");
  return { commands: [], final: "" };
};
export const good = [
  (tools) => {
    tools.write(
      "src/store.mjs",
      'import { readFileSync, writeFileSync } from "node:fs";\nexport const openStore = (file) => ({ async save(notes) { writeFileSync(file, JSON.stringify(notes)); }, async load() { return JSON.parse(readFileSync(file, "utf8")); } });\n',
    );
    tools.git("commit", "-qam", "Save in order");
    return land(tools);
  },
];
export const bad = [land];
