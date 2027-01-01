import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { migrationCount } from "../../../scripts/release-warnings.mjs";
import { SCHEMA_VERSION } from "../src/db.js";

// A release's notes say when the database moves to a newer version, from
// db.ts's source at two commits (scripts/release-warnings.mjs). Read as text,
// it must come to the version this server builds, or a move would go unsaid.
it("the release notes read the schema version this server builds", () => {
  const source = readFileSync(join(import.meta.dirname, "../src/db.ts"), "utf8");
  expect(migrationCount(source)).toBe(SCHEMA_VERSION);
});
