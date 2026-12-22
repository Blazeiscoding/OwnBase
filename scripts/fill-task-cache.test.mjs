import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checksCommands, sortCache } from "./fill-task-cache.mjs";

test("every Turbo command Checks runs is read from ci.yml, and one it cannot read is refused", () => {
  const { commands, env } = checksCommands(readFileSync(".github/workflows/ci.yml", "utf8"));
  assert.match(env.VITEST_MAX_WORKERS, /^\d+$/);
  for (const part of ["typecheck", "build", "@ownbase/server", "@ownbase/ui"])
    assert(
      commands.some((command) => command.includes(part)),
      part,
    );
  assert(!commands.some((command) => command.includes("typecheck:automation")));

  const yaml = (run, workers = "2") =>
    `# turbo run in a comment\n- run: ${run}\n  env:\n    VITEST_MAX_WORKERS: "${workers}"\n`;
  assert.deepEqual(checksCommands(yaml("pnpm typecheck")).commands, ["pnpm typecheck"]);
  for (const run of [
    "pnpm exec turbo run test --shard=${{ matrix.part }}",
    ">-\n    pnpm exec turbo run test",
    "pnpm typecheck && pnpm build",
  ])
    assert.throws(() => checksCommands(yaml(run)), /cannot read/, run);
  assert.throws(
    () => checksCommands(yaml("pnpm build") + yaml("pnpm typecheck", "4")),
    /2 values, not one/,
  );
});

test("the cache keeps this commit's tasks, and one that is not there is named", () => {
  const files = ["92dda642143ef071.tar.zst", "92dda642143ef071-meta.json", "0123456789abcdef.tar"];
  assert.deepEqual(sortCache(files, new Set(["92dda642143ef071", "aaaaaaaaaaaaaaaa"])), {
    unused: ["0123456789abcdef.tar"],
    missing: ["aaaaaaaaaaaaaaaa"],
  });
});
