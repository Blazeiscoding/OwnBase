import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { oneOf, shape } from "../src/core/rows.js";

describe("typed rows", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE t (id TEXT, n INTEGER, kind TEXT, note TEXT, data BLOB);
      INSERT INTO t VALUES ('a', 1, 'dm', NULL, x'0102');
      INSERT INTO t VALUES ('b', 2, 'public', 'hi', NULL);`);
  });
  afterEach(() => db.close());

  const row = shape({
    id: "text",
    n: "number",
    kind: oneOf({ dm: true, public: true }),
    note: "text?",
    data: "bytes?",
  });

  it("reads the named columns, leaving others out", () => {
    const rows = row.pick("id", "note").all(db.prepare("SELECT * FROM t ORDER BY id"));
    expect(rows).toEqual([
      { id: "a", note: null },
      { id: "b", note: "hi" },
    ]);
    const first = row.get(db.prepare("SELECT * FROM t WHERE id = ?"), "a")!;
    expect(first.kind).toBe("dm");
    expect([...first.data!]).toEqual([1, 2]);
    expect(row.get(db.prepare("SELECT * FROM t WHERE id = ?"), "z")).toBeUndefined();
  });

  it("refuses a column that is missing, NULL where it may not be, or of another type", () => {
    expect(() => row.all(db.prepare("SELECT id, n, kind, note FROM t"))).toThrow(/data/);
    expect(() =>
      shape({ note: "text" }).get(db.prepare("SELECT note FROM t WHERE id = 'a'")),
    ).toThrow(/note/);
    expect(() => shape({ id: "number" }).get(db.prepare("SELECT id FROM t"))).toThrow(/id/);
  });
});
