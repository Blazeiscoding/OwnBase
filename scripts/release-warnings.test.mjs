import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  MIGRATIONS_FILE,
  migrationCount,
  releaseWarnings,
  setupWarnings,
} from "./release-warnings.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = fileURLToPath(new URL("./release-warnings.mjs", import.meta.url));

/** A db.ts with `count` migrations, each with SQL that holds commas and brackets. */
const dbSource = (count) =>
  [
    'import { SCHEMA } from "./schema.js";',
    "",
    "const MIGRATIONS: string[] = [",
    ...Array.from({ length: count }, (_, at) =>
      [
        `  // v${at + 1}, with a comma, and a ] in a comment`,
        "  `",
        `  CREATE TABLE t${at} (a, b);`,
        "  `,",
      ].join("\n"),
    ),
    "];",
    "",
    "export const SCHEMA_VERSION = MIGRATIONS.length;",
    "",
  ].join("\n");

/**
 * A repository whose main line has a release at one migration, then whatever
 * `steps` add: each a pull request merged with `--no-ff`, which may add
 * migrations and carry commit messages of its own.
 */
function history(steps, { tagged = true } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "release-warnings-"));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "tag.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  const writeDb = (count) => {
    mkdirSync(dirname(join(cwd, MIGRATIONS_FILE)), { recursive: true });
    writeFileSync(join(cwd, MIGRATIONS_FILE), dbSource(count));
    git("add", MIGRATIONS_FILE);
  };
  git("init", "-q", "-b", "main");
  let migrations = 1;
  writeDb(migrations);
  git("commit", "-q", "-m", "first");
  if (tagged) git("tag", "v0.1.0");
  steps.forEach(({ add = 0, messages = ["work"], merge = "" }, at) => {
    const branch = `change-${at}`;
    git("checkout", "-q", "-b", branch);
    if (add) writeDb((migrations += add));
    for (const message of messages) git("commit", "-q", "--allow-empty", "-m", message);
    git("checkout", "-q", "main");
    const subject = `Merge pull request #${at + 10} from x/${branch}`;
    git("merge", "-q", "--no-ff", branch, "-m", merge ? `${subject}\n\n${merge}` : subject);
  });
  return { cwd, git, head: git("rev-parse", "HEAD") };
}

function inHistory(steps, check, options) {
  const repo = history(steps, options);
  try {
    check(repo);
  } finally {
    rmSync(repo.cwd, { recursive: true, force: true });
  }
}

test("counts the migrations in db.ts as the server does", () => {
  assert.equal(migrationCount(dbSource(3)), 3);
  assert.equal(migrationCount("const MIGRATIONS: string[] = [];"), 0);
  // Strings, comments and expressions of every kind, a trailing comma or none.
  assert.equal(
    migrationCount(
      "const MIGRATIONS = [`a ${f({ b: [1, 2] })} c`, \"d,]\", 'e\\',', /* , */ `g` // h, ]\n, x.y(1, 2)];",
    ),
    5,
  );
  assert.equal(migrationCount("const OTHER = [`a`];"), null);
  assert.equal(migrationCount("const MIGRATIONS = [`a`, `b`"), null);
  // The real file: test/schemaVersion.test.ts in the server checks it is SCHEMA_VERSION.
  assert.ok(migrationCount(readFileSync(join(ROOT, MIGRATIONS_FILE), "utf8")) >= 80);
});

test("reads each marked line once, in the order the commits came", () => {
  assert.deepEqual(
    setupWarnings(
      [
        "fix: proxies",
        "",
        "Before you update: a server started with a name in --trusted-proxies stops.",
        "  Before you update:   Set OWNBASE_X first.  ",
        "Before you update:",
        "before you update: lower case is not the marker",
        "Not at the start. Before you update: no",
        "",
        "Before you update: a server started with a name in --trusted-proxies stops.",
      ].join("\n"),
    ),
    ["a server started with a name in --trusted-proxies stops.", "Set OWNBASE_X first."],
  );
});

test("a release with nothing to warn about", () => {
  inHistory([{ messages: ["fix: a typo"] }, {}], ({ cwd, head }) => {
    assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.2.0" }), {
      previousTag: "v0.1.0",
      schema: null,
      setup: [],
    });
  });
});

test("a release whose database moves to a newer version", () => {
  inHistory([{ add: 1 }, { add: 2 }], ({ cwd, head }) => {
    assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.2.0" }).schema, {
      from: 1,
      to: 4,
    });
  });
});

test("a release with a change marked as one that may stop a setup from starting", () => {
  const branch = "Before you update: a server started with a name in --trusted-proxies stops.";
  const merged = "Before you update: Set OWNBASE_DATA before starting.";
  inHistory(
    [{ messages: ["fix: proxies", `fix: proxies\n\n${branch}`] }, { merge: merged }],
    ({ cwd, head }) => {
      assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.2.0" }), {
        previousTag: "v0.1.0",
        schema: null,
        setup: [branch, merged].map((line) => line.slice("Before you update: ".length)),
      });
    },
  );
});

test("a line marked before the release before is not warned about again", () => {
  inHistory([{ messages: ["fix\n\nBefore you update: old news."] }, {}], ({ cwd, git, head }) => {
    git("tag", "v0.1.1", "HEAD^");
    assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.2.0" }), {
      previousTag: "v0.1.1",
      schema: null,
      setup: [],
    });
  });
});

test("the first release has nothing to update from", () => {
  inHistory(
    [{ add: 1, messages: ["Before you update: first."] }],
    ({ cwd, git, head }) => {
      assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.1.0" }), {
        previousTag: null,
        schema: null,
        setup: [],
      });
      // A rerun, whose own tag is already on the commit, is still the first.
      git("tag", "v0.1.0");
      assert.equal(releaseWarnings({ cwd, revision: head, tag: "v0.1.0" }).previousTag, null);
    },
    { tagged: false },
  );
});

test("a rerun whose own tag is already on the commit compares with the release before", () => {
  inHistory([{ add: 1 }], ({ cwd, git, head }) => {
    git("tag", "v0.2.0");
    assert.deepEqual(releaseWarnings({ cwd, revision: head, tag: "v0.2.0" }).schema, {
      from: 1,
      to: 2,
    });
  });
});

test("the command writes what it found", () => {
  inHistory([{ add: 1, messages: ["Before you update: check the proxy."] }], ({ cwd, head }) => {
    const out = join(cwd, "warnings.json");
    execFileSync(process.execPath, [SCRIPT, "--revision", head, "--tag", "v0.2.0", "--out", out], {
      cwd,
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), {
      previousTag: "v0.1.0",
      schema: { from: 1, to: 2 },
      setup: ["check the proxy."],
    });
  });
});
