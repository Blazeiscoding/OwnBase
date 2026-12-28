import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../src/store.mjs";

const fresh = () => openStore(join(mkdtempSync(join(tmpdir(), "notes-")), "notes.json"));

test("a saved note loads", async () => {
  const store = fresh();
  await store.save(["milk"]);
  assert.deepEqual(await store.load(), ["milk"]);
});

test("a save replaces what was there", async () => {
  const store = fresh();
  await store.save(["milk"]);
  await store.save(["eggs"]);
  assert.deepEqual(await store.load(), ["eggs"]);
});

test("a second save waits for the first", async () => {
  const store = fresh();
  await Promise.all([store.save("first"), store.save("second")]);
  assert.equal(await store.load(), "second");
});
