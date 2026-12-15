import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cachePreparedStatements, openDb } from "../src/db.js";

/**
 * A connection keeps the statements it prepares, by their SQL, so asking the
 * same query again does not compile it again.
 */
describe("prepared statements", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = cachePreparedStatements(new DatabaseSync(":memory:"), 3);
    db.exec("CREATE TABLE t (n INTEGER)");
  });
  afterEach(() => db.close());

  it("hands back the same statement for the same SQL, and each run starts afresh", () => {
    const insert = db.prepare("INSERT INTO t (n) VALUES (?)");
    expect(db.prepare("INSERT INTO t (n) VALUES (?)")).toBe(insert);
    insert.run(1);
    db.prepare("INSERT INTO t (n) VALUES (?)").run(2);
    const read = "SELECT n FROM t WHERE n >= ? ORDER BY n";
    expect(db.prepare(read).get(1)).toEqual({ n: 1 });
    // A `get` stops at the first row; the next run is not left partway.
    expect(db.prepare(read).all(1)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(db.prepare(read).all(2)).toEqual([{ n: 2 }]);
  });

  it("lets go of the statement used longest ago past its limit", () => {
    const first = db.prepare("SELECT 1");
    const second = db.prepare("SELECT 2");
    db.prepare("SELECT 3");
    expect(db.prepare("SELECT 1")).toBe(first);
    db.prepare("SELECT 4");
    expect(db.prepare("SELECT 1")).toBe(first);
    expect(db.prepare("SELECT 2")).not.toBe(second);
  });

  it("keeps working when the table changes under a kept statement", () => {
    const read = db.prepare("SELECT * FROM t");
    db.exec("ALTER TABLE t ADD COLUMN label TEXT");
    db.prepare("INSERT INTO t (n, label) VALUES (?, ?)").run(5, "five");
    expect(read.all()).toEqual([{ n: 5, label: "five" }]);
  });

  it("does not keep a statement that could not be prepared", () => {
    expect(() => db.prepare("SELECT * FROM missing")).toThrow();
    db.exec("CREATE TABLE missing (n INTEGER)");
    expect(db.prepare("SELECT * FROM missing").all()).toEqual([]);
  });

  it("is how a workspace's database is opened", () => {
    const workspace = openDb(":memory:");
    try {
      expect(workspace.prepare("SELECT 1 AS one")).toBe(workspace.prepare("SELECT 1 AS one"));
    } finally {
      workspace.close();
    }
  });
});
