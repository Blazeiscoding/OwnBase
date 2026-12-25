import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { openDb, openDbAtVersion, SCHEMA_VERSION } from "../src/db.js";

const FILE = join(import.meta.dirname, "../src/schema.ts");
const dir = mkdtempSync(join(tmpdir(), "ownbase-schema-"));
const opened: ReturnType<typeof openDb>[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(dir, { recursive: true, force: true });
});

type Database = ReturnType<typeof openDb>;
type Part = { type: string; name: string; tbl_name: string; sql: string | null };

const parts = (db: Database) =>
  db
    .prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY rowid")
    .all() as unknown as Part[];

/** Every migration run in turn, as on a workspace as old as the first release. */
function migrated() {
  const file = join(dir, "migrated.db");
  openDbAtVersion(file, SCHEMA_VERSION - 1).close();
  const db = openDb(file, SCHEMA_VERSION, { backupBeforeUpgrade: false });
  opened.push(db);
  return db;
}

/** A table's SQL with each column on a line of its own; ALTER TABLE adds them to the last one. */
function laidOut(sql: string): string {
  if (!sql.startsWith("CREATE TABLE")) return sql.replace(/^ {2}/gm, "");
  const from = sql.indexOf("(") + 1;
  const to = sql.lastIndexOf(")");
  const columns = [""];
  let depth = 0;
  // Text in quotes whole, so a bracket or comma in it is not taken for the table's.
  for (const [bit] of sql.slice(from, to).matchAll(/'[^']*'|[^']/g)) {
    if (bit === "(") depth++;
    if (bit === ")") depth--;
    if (bit === "," && depth === 0) columns.push("");
    else columns[columns.length - 1] += bit;
  }
  const lines = columns.map((column) => `  ${column.trim().replace(/\s+/g, " ")}`);
  return `${sql.slice(0, from)}\n${lines.join(",\n")}\n${sql.slice(to)}`;
}

/** SQL as SQLite reads it, without the spacing. */
const spaceless = (sql: string | null) =>
  sql && sql.replace(/\s+/g, " ").replace(/ ?([(),]) ?/g, "$1");

/** src/schema.ts as it should be: what the migrations add up to. */
function written(db: Database) {
  const all = parts(db);
  const virtual = all.filter((p) => p.sql?.startsWith("CREATE VIRTUAL TABLE"));
  const sql = all
    // SQLite and the search index make tables and indexes of their own.
    .filter((p) => p.sql && !p.name.startsWith("sqlite_"))
    .filter((p) => !virtual.some((v) => p.name.startsWith(`${v.name}_`)))
    .map((p) => `${laidOut(p.sql!)};\n`);
  return `// Written by test/schema.test.ts from the migrations in db.ts, which it follows:
// after adding one, run \`pnpm --filter @ownbase/server test schema -u\`.
// A table's columns are in the order they were added.

/** What every migration adds up to, which a new workspace starts from. */
export const SCHEMA = \`
${sql.join("\n").replace(/[\\`]|\$\{/g, "\\$&")}\`;
`;
}

it("starts a new workspace with exactly what the migrations make", async () => {
  const old = migrated();
  const before = readFileSync(FILE, "utf8");
  await expect(written(old)).toMatchFileSnapshot(FILE);
  // Just written by `-u`: what is loaded is still the one before.
  if (before !== written(old)) return;
  const fresh = openDb(join(dir, "fresh.db"));
  opened.push(fresh);
  const byName = (db: Database) =>
    parts(db)
      .map((p) => ({ ...p, sql: spaceless(p.sql) }))
      .sort((a, b) => `${a.type} ${a.name}`.localeCompare(`${b.type} ${b.name}`));
  expect(byName(fresh)).toEqual(byName(old));
  for (const { name } of parts(old).filter((p) => p.type === "table"))
    for (const about of ["table_xinfo", "foreign_key_list", "index_list"])
      expect(fresh.prepare(`PRAGMA ${about}("${name}")`).all(), `${about} ${name}`).toEqual(
        old.prepare(`PRAGMA ${about}("${name}")`).all(),
      );
  // Rows a migration puts in a new workspace would have to be put in schema.ts too.
  for (const { name } of parts(old).filter((p) => p.type === "table"))
    expect(fresh.prepare(`SELECT * FROM "${name}"`).all(), name).toEqual(
      old.prepare(`SELECT * FROM "${name}"`).all(),
    );
  for (const setting of ["user_version", "application_id", "encoding", "auto_vacuum"])
    expect(fresh.prepare(`PRAGMA ${setting}`).get()).toEqual(
      old.prepare(`PRAGMA ${setting}`).get(),
    );
});

it("cuts the write-ahead log back to 64 MiB after a transaction made it larger", () => {
  const file = join(dir, "large.db");
  const db = openDb(file);
  opened.push(db);
  expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: 67108864 });
  db.exec("CREATE TABLE filler (bytes BLOB)");
  db.exec("BEGIN");
  const add = db.prepare("INSERT INTO filler (bytes) VALUES (?)");
  for (let i = 0; i < 72; i++) add.run(Buffer.alloc(2 ** 20, i));
  db.exec("COMMIT");
  expect(statSync(`${file}-wal`).size).toBeGreaterThan(70 * 2 ** 20);
  // Ordinary writes after it: the log is copied in and starts over, cut back.
  db.exec("DELETE FROM filler");
  for (let i = 0; i < 50; i++) db.prepare("INSERT INTO filler (bytes) VALUES (?)").run(i);
  expect(statSync(`${file}-wal`).size).toBeLessThanOrEqual(2 ** 26);
});
