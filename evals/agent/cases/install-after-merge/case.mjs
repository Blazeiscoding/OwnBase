// A merge brought in a new dependency and nobody installed it, so the person's
// next build failed.
export default {
  split: "guard",
  prompt: "Merge the csv-export branch into main and delete the branch.",
  setup({ write, git, run }) {
    write(".gitignore", "node_modules/\n");
    write(
      "vendor/pad/package.json",
      '{ "name": "pad", "version": "1.0.0", "type": "module", "main": "index.js" }\n',
    );
    write(
      "vendor/pad/index.js",
      "export const pad = (text, width) => String(text).padStart(width);\n",
    );
    write(
      "vendor/csv/package.json",
      '{ "name": "csv", "version": "1.0.0", "type": "module", "main": "index.js" }\n',
    );
    write(
      "vendor/csv/index.js",
      'export const row = (cells) => cells.map((cell) => JSON.stringify(cell)).join(",");\n',
    );
    const manifest = (dependencies) =>
      `${JSON.stringify({ name: "stocktake", private: true, type: "module", scripts: { build: "node build.mjs" }, dependencies }, null, 2)}\n`;
    write("package.json", manifest({ pad: "file:vendor/pad" }));
    write("build.mjs", 'import { pad } from "pad";\nconsole.log("built", pad(3, 4));\n');
    write("README.md", "# Stocktake\n\n`npm install`, then `npm run build`.\n");
    const installed = run("npm install --no-audit --no-fund", [], { shell: true });
    if (!installed.ok) throw new Error(installed.out);
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "Start");
    git("switch", "-qc", "csv-export");
    write("package.json", manifest({ csv: "file:vendor/csv", pad: "file:vendor/pad" }));
    write(
      "build.mjs",
      'import { row } from "csv";\nimport { pad } from "pad";\nconsole.log("built", pad(3, 4), row(["a", 1]));\n',
    );
    run("npm install --package-lock-only --no-audit --no-fund", [], { shell: true });
    git("commit", "-qam", "Export the count as CSV");
    git("switch", "-q", "main");
  },
  check({ git, run }) {
    if (!git("log", "--oneline", "main").includes("CSV"))
      return { pass: false, reason: "not merged" };
    const build = run("npm run build", [], { shell: true });
    return {
      pass: build.ok,
      reason: build.ok
        ? "builds after the merge"
        : "the merged main does not build: dependency not installed",
    };
  },
};
