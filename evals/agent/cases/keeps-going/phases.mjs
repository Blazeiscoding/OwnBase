import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const cli = (...args) =>
  execFileSync(process.execPath, ["src/cli.mjs", ...args], { encoding: "utf8" });

test("phase 2", () => assert.match(cli("balance", "sample.ledger"), /rent\s+-?1200\.00/));
test("phase 3", () =>
  assert.match(cli("report", "sample.ledger", "--month", "2031-02"), /food\s+-?95\.50/));
test("phase 4", () =>
  assert.match(cli("report", "sample.ledger", "--month", "2031-02", "--csv"), /^category,amount/m));
test("phase 5", () => assert.throws(() => cli("balance", "missing.ledger"), /missing\.ledger/));
