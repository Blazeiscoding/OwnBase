import assert from "node:assert/strict";
import { test } from "node:test";
import { compare } from "./long-functions.mjs";

const long = (name, lines) => ({ file: "a.ts", name, line: 1, lines });

test("a function within its allowance passes, and one line over does not", () => {
  const allowances = { "a.ts": { one: 200 } };
  assert.deepEqual(compare([long("one", 200)], allowances).over, []);
  assert.deepEqual(compare([long("one", 201)], allowances).over, [
    { ...long("one", 201), allowed: 200 },
  ]);
});

test("a new long function has no allowance, whatever others in its file have", () => {
  const { over } = compare([long("one", 200), long("two", 151)], { "a.ts": { one: 200 } });
  assert.deepEqual(over, [{ ...long("two", 151), allowed: null }]);
});

test("allowances follow their functions down, and never up", () => {
  const allowances = { "a.ts": { same: 200, shorter: 300, longer: 160 }, "gone.ts": { was: 170 } };
  const found = [long("same", 191), long("shorter", 290), long("longer", 400)];
  const { lowered, slack } = compare(found, allowances);
  assert.deepEqual(lowered, { "a.ts": { same: 200, shorter: 290, longer: 160 } });
  assert.equal(slack, 2);
});
