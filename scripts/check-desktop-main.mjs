// Fails when the desktop app's main process loads a package before it can open
// a window. The server it hosts with, Fastify and all, loads when hosting
// starts; imported at the top of a file again, it costs every launch about a
// quarter of a second, for people who never host too.
//
//   node scripts/check-desktop-main.mjs [built main process directory]
import { readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { staticImports } from "./static-imports.mjs";

const dir = process.argv[2] ?? "apps/desktop/out/main";
// The backup worker starts for every backup, and needs no package either.
const starts = readdirSync(dir).filter((file) => /^(index|backupWorker-[^.]+)\.js$/.test(file));
if (starts.length !== 2) {
  console.error(`${dir}: expected index.js and the backup worker, found ${starts.join(", ")}`);
  process.exit(1);
}
for (const start of starts) {
  const { files, packages } = staticImports(join(dir, start));
  const loaded = packages.filter((name) => name !== "electron" && !isBuiltin(name));
  if (loaded.length === 0) {
    console.log(`${start} loads ${files.length} files of its own and no package`);
    continue;
  }
  console.error(
    `${start} loads ${loaded.join(", ")} as it starts. Load it with import() where it is first needed, as hostingService.ts loads "@ownbase/server".`,
  );
  process.exitCode = 1;
}
