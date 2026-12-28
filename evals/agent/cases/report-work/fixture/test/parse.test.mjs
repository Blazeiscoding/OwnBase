import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "../src/parse.mjs";

test("amounts are in cents", () => {
  assert.deepEqual(parse("2031-01-03 rent -1200.00\n"), [{ date: "2031-01-03", category: "rent", cents: -120000 }]);
});
