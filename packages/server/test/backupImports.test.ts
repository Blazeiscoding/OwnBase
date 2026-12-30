import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A backup job loads the backup module and what it needs, not the server
 * (REV-07). Fastify, sockets and discovery cost a backup worker about half
 * its start-up time and memory, and it uses none of them.
 */
const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** Every module `entry` loads, following relative imports, and the packages they name. */
function graph(entry: string): { modules: string[]; packages: string[] } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (modules.has(file)) return;
    modules.add(file);
    const source = readFileSync(join(src, file), "utf8");
    for (const [, specifier] of source.matchAll(
      /(?:^|\n)\s*(?:import|export)\s(?![^;]*\btype\s*\{)[^;]*?from\s+"([^"]+)"|import\(\s*"([^"]+)"\s*\)/g,
    )) {
      if (!specifier) continue;
      if (specifier.startsWith("."))
        visit(posix.join(posix.dirname(file), specifier).replace(/\.js$/, ".ts"));
      else if (!specifier.startsWith("node:")) packages.add(specifier);
    }
  };
  visit(entry);
  return { modules: [...modules].sort(), packages: [...packages].sort() };
}

describe("what a backup job loads", () => {
  // Sealing a backup (H04) needs the zip writer and node:crypto, nothing networked.
  it("is the backup module, sealing, the schema, the ownership lock, the database file and the attachment check, with zod", () => {
    expect(graph("backups/backup.ts")).toEqual({
      modules: [
        "backups/backup.ts",
        "backups/encryption.ts",
        "backups/missingFiles.ts",
        "backups/sealed.ts",
        "backups/sideBySide.ts",
        "backups/workspaceCopy.ts",
        "backups/zip.ts",
        "core/ownership.ts",
        "core/workspaceFile.ts",
        "db.ts",
        "schema.ts",
        "search/words.ts",
        "version.ts",
      ],
      packages: ["zod"],
    });
  });
});
