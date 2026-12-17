// What a built script loads before it runs, for the checks on built output
// (check-web-bundle.mjs, check-desktop-main.mjs).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** `import ... from "x"`, `import "x"` and `export ... from "x"`, minified or not, but not `import("x")`. */
const STATIC_IMPORT = /\b(?:import\s*|(?:import|export)\b[^"'`;()=]*?\bfrom\s*)["']([^"'\n]+)["']/g;

/**
 * Follows a built ES module's static imports. Returns the files it loads,
 * itself first, and the packages and Node modules any of them names.
 */
export function staticImports(entry) {
  const files = new Set();
  const packages = new Set();
  const follow = (file) => {
    if (files.has(file)) return;
    files.add(file);
    for (const [, from] of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      if (from.startsWith(".")) follow(join(dirname(file), from));
      else packages.add(from);
    }
  };
  follow(entry);
  return { files: [...files], packages: [...packages] };
}
