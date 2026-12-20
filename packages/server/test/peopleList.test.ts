import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";
import { Store } from "../src/store.js";

/**
 * Everyone is read on every connect, so the list is kept between reads. It
 * must never say anything other than what `users` says now, whoever wrote it.
 */
let dir: string;
let db: DatabaseSync;
let store: Store;

const member = (handle: string) =>
  store.people.create({
    handle,
    displayName: handle,
    passwordHash: "test-hash-not-a-credential",
    salt: "test-salt",
    role: "member",
  });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ownbase-people-"));
  db = openDb(join(dir, "workspace.db"));
  store = new Store(db);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("the list of everyone", () => {
  it("is read once while nothing changes, and each caller gets an array of its own", () => {
    member("ana");
    const first = store.people.list();
    const second = store.people.list();
    expect(second).not.toBe(first);
    expect(second[0]).toBe(first[0]);
    first.pop();
    expect(store.people.list()).toHaveLength(1);
    expect(Object.isFrozen(second[0])).toBe(true);
  });

  it("follows a write made through this store, another store or plain SQL", () => {
    const ana = member("ana");
    expect(store.people.list().map((user) => user.handle)).toEqual(["ana"]);
    member("ben");
    expect(store.people.list().map((user) => user.handle)).toEqual(["ana", "ben"]);
    store.people.update(ana.id, { displayName: "Ana R" });
    expect(store.people.list()[0]?.displayName).toBe("Ana R");
    db.prepare("UPDATE users SET title = 'Chef' WHERE id = ?").run(ana.id);
    expect(store.people.list()[0]?.title).toBe("Chef");
    db.prepare("DELETE FROM users WHERE handle = 'ben'").run();
    expect(store.people.list().map((user) => user.handle)).toEqual(["ana"]);
  });

  it("follows a write made through another connection to the same file", () => {
    const ana = member("ana");
    expect(store.people.list()[0]?.displayName).toBe("ana");
    const other = new DatabaseSync(join(dir, "workspace.db"));
    try {
      other.prepare("UPDATE users SET display_name = 'Ana elsewhere' WHERE id = ?").run(ana.id);
    } finally {
      other.close();
    }
    expect(store.people.list()[0]?.displayName).toBe("Ana elsewhere");
  });

  it("does not keep what a transaction read before it was undone", () => {
    member("ana");
    expect(store.people.list()).toHaveLength(1);
    db.exec("BEGIN");
    member("ben");
    expect(store.people.list()).toHaveLength(2);
    db.exec("ROLLBACK");
    expect(store.people.list().map((user) => user.handle)).toEqual(["ana"]);
  });

  it("is written as JSON once while nothing changes, and follows every write the list does", () => {
    const ana = member("ana");
    const json = store.people.listJson();
    expect(JSON.parse(json)).toEqual(store.people.list());
    expect(store.people.listJson()).toBe(json);
    store.people.update(ana.id, { displayName: "Ana R" });
    expect(JSON.parse(store.people.listJson())).toEqual(store.people.list());
    expect(JSON.parse(store.people.listJson())[0].displayName).toBe("Ana R");
    db.prepare("UPDATE users SET title = 'Chef' WHERE id = ?").run(ana.id);
    expect(JSON.parse(store.people.listJson())[0].title).toBe("Chef");
    db.exec("BEGIN");
    member("ben");
    expect(JSON.parse(store.people.listJson())).toHaveLength(2);
    db.exec("ROLLBACK");
    expect(
      JSON.parse(store.people.listJson()).map((user: { handle: string }) => user.handle),
    ).toEqual(["ana"]);
  });
});
