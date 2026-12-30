import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  MAX_ATTEMPTS,
  followUp,
  isQueued,
  isReady,
  macGate,
  runUnlessReady,
} from "./release-mac.mjs";

// The API's answers, cut to the fields the gate reads: the mac job of run
// 51018816581, which never got a runner, and what GitHub wrote on it.
const neverStarted = {
  name: "mac",
  status: "completed",
  conclusion: "cancelled",
  steps: [],
  runner_id: 0,
  runner_name: "",
};
const says = (message) => [
  { annotation_level: "failure", message },
  {
    annotation_level: "notice",
    message:
      "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.",
  },
];
const noRunner = says(
  "The job was not acquired by Runner of type hosted even after multiple attempts",
);

// The stop jobs run only after a Mac build that succeeded; without a runner for
// mac, mac-intel found none either unless a test says otherwise.
const results = (mac, over = {}) =>
  Object.fromEntries(
    Object.entries({
      plan: "success",
      windows: "success",
      unit: "success",
      mac,
      // Ends as a success when it stopped itself for the other.
      "mac-intel": mac,
      "stop-mac": "skipped",
      "stop-mac-intel": "skipped",
      ...over,
    }).map(([name, result]) => [name, { result }]),
  );
const intelNeverStarted = { ...neverStarted, name: "mac-intel" };
const facts = (over = {}) => ({
  // What the workflow is given for it, where the API says "cancelled".
  needs: results("abandoned"),
  event: "push",
  ref: "refs/heads/main",
  jobs: [
    neverStarted,
    intelNeverStarted,
    { name: "windows", status: "completed", conclusion: "success" },
  ],
  annotations: noRunner,
  intelAnnotations: noRunner,
  tagged: [],
  ...over,
});

test("a release from main goes on without a Mac job that never got a runner", () => {
  assert.deepEqual(macGate(facts()), { mac: "missing", from: "none" });
  // On a pull request too, which stops before publishing.
  assert.deepEqual(macGate(facts({ event: "pull_request", ref: "refs/pull/1/merge" })), {
    mac: "missing",
    from: "none",
  });
  assert.deepEqual(macGate({ needs: results("success"), event: "push", ref: "refs/tags/v1.0.0" }), {
    mac: "built",
    from: "mac",
  });
});

test("any other end of the Mac job, or doubt about it, stops the release", () => {
  const refused = (over, why) => assert.match(macGate(facts(over)).refused ?? "went on", why);
  refused({ needs: results("failure") }, /mac job ended as failure/);
  refused({ needs: results("skipped") }, /mac job ended as skipped/);
  // Run 51014651882, cancelled by a person while its Mac job waited, and run
  // 51016663733, by a newer push: no steps and no runner in either.
  refused(
    {
      needs: results("cancelled"),
      annotations: says("The run was canceled by @Blazeiscoding."),
    },
    /canceled by @/,
  );
  refused(
    {
      annotations: says("Canceling since a higher priority waiting request for Release-659 exists"),
    },
    /higher priority/,
  );
  // GitHub's words beside a person's, or none at all.
  refused(
    { annotations: [...noRunner, ...says("The run was canceled by @Blazeiscoding.")] },
    /does not say/,
  );
  refused({ annotations: [] }, /does not say/);
  // One that started, then timed out or was cancelled.
  refused(
    { jobs: [{ ...neverStarted, steps: [{ name: "Set up job" }], runner_id: 1000014792 }] },
    /got a runner/,
  );
  refused({ jobs: [] }, /lists 0 mac jobs/);
});

test("an Intel Mac's build counts when it was ready first and stopped the other", () => {
  const intel = (result, over = {}, mac = "cancelled") =>
    macGate(
      facts({
        needs: results(mac, {
          "mac-intel": result,
          "stop-mac": result === "success" ? "success" : "skipped",
        }),
        ...over,
      }),
    );
  const built = { mac: "built", from: "mac-intel" };
  // Whether the mac job was still queued, already running, or gave up by itself.
  assert.deepEqual(intel("success"), built);
  assert.deepEqual(intel("success", {}, "abandoned"), built);
  // A tag or a run by hand needs a Mac build, and an Intel one is one.
  assert.deepEqual(intel("success", { ref: "refs/tags/v1.0.0" }), built);
  assert.deepEqual(intel("success", { tagged: ["v0.2.0-alpha.136"] }), built);
  // Both ready at once: the Apple silicon one. It counts whatever became of
  // the build beside it, stopped while it waited for a runner or failed.
  for (const result of ["success", "cancelled", "failure"])
    assert.deepEqual(intel(result, {}, "success"), { mac: "built", from: "mac" });
  // A mac job that ran and failed stops the release, whatever the other did.
  assert.match(intel("success", {}, "failure").refused, /mac job ended as failure/);
  // Nothing says why mac ended if the job that stops it did not run.
  assert.match(
    macGate(facts({ needs: results("cancelled", { "mac-intel": "success" }) })).refused,
    /stop-mac ended as skipped/,
  );
  // Run 51567933965: the rerun for alpha.136's Mac build.
  assert.match(
    intel("abandoned", { tagged: ["v0.2.0-alpha.136"] }).refused,
    /alpha\.136 was already released/,
  );
  // A failed or skipped Intel build stops the release when there is no other.
  for (const result of ["failure", "skipped"])
    assert.match(intel(result).refused, new RegExp(`mac-intel job ended as ${result}`));
  assert.match(
    intel("cancelled", {
      jobs: [neverStarted, { ...intelNeverStarted, steps: [{ name: "Set up job" }], runner_id: 7 }],
    }).refused,
    /mac-intel job got a runner/,
  );
  assert.match(
    intel("abandoned", { intelAnnotations: says("The run was canceled by @Blazeiscoding.") })
      .refused,
    /mac-intel job does not say/,
  );
  assert.match(intel("abandoned", { jobs: [neverStarted] }).refused, /lists 0 mac-intel jobs/);
});

test("a tag, a run by hand, a second try at a commit or another job's end needs everything", () => {
  const refused = (over, why) => assert.match(macGate(facts(over)).refused ?? "went on", why);
  refused({ ref: "refs/tags/v1.0.0" }, /only a release from main/);
  refused({ event: "workflow_dispatch" }, /only a release from main/);
  refused({ tagged: ["v0.2.0-alpha.122"] }, /v0\.2\.0-alpha\.122 was already released/);
  for (const result of ["abandoned", "cancelled", "skipped", "failure"])
    refused({ needs: results("abandoned", { unit: result }) }, new RegExp(`unit ended as`));
});

test("the repeated tests may be skipped only when plan said so", () => {
  const needs = (tests, over = {}) => ({
    ...results("success", { unit: "skipped", browser: "skipped", ...over }),
    plan: { result: "success", outputs: { build: "true", tests } },
  });
  const answer = (needs, over = {}) => macGate(facts({ needs, ...over }));
  assert.deepEqual(answer(needs("skip")), { mac: "built", from: "mac" });
  assert.deepEqual(answer(needs("skip"), { event: "pull_request", ref: "refs/pull/1/merge" }), {
    mac: "built",
    from: "mac",
  });
  // Together with Mac jobs that never got a runner.
  assert.deepEqual(
    answer({
      ...needs("skip"),
      mac: { result: "abandoned" },
      "mac-intel": { result: "abandoned" },
    }),
    { mac: "missing", from: "none" },
  );
  for (const tests of ["repeat", "", undefined])
    assert.match(answer(needs(tests)).refused, /unit ended as skipped/);
  // A cancelled or failed one stops it all the same, and so does another job's skip.
  for (const result of ["cancelled", "abandoned", "failure"])
    assert.match(answer(needs("skip", { browser: result })).refused, /browser ended as/);
  assert.match(answer(needs("skip", { windows: "skipped" })).refused, /windows ended as skipped/);
  for (const over of [{ ref: "refs/tags/v1.0.0" }, { event: "workflow_dispatch" }])
    assert.match(answer(needs("skip"), over).refused, /unit ended as skipped/);
});

test("the follower reruns the newest run from main until the newest release has a Mac build", () => {
  const now = Date.parse("2026-12-22T18:00:00Z");
  const run = (over) => ({
    id: 2,
    event: "push",
    head_branch: "main",
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
    created_at: "2026-12-22T12:28:08Z",
    ...over,
  });
  const older = run({ id: 1, created_at: "2026-12-22T09:10:24Z" });
  const tag = run({ id: 3, head_branch: "v1.0.0", created_at: "2026-12-22T13:00:00Z" });
  const latest = { tag: "v0.2.0-alpha.122", files: { "OwnBase.AppImage": {} } };
  const decide = (newest, more = [], feed = latest) =>
    followUp({ latest: feed, runs: [older, run(newest), ...more], now });

  assert.deepEqual(decide({}, [tag]), { rerun: 2 });
  const withMac = {
    tag: "v0.2.0-alpha.123",
    files: { "OwnBase-0.2.0-alpha.123-universal.dmg": {} },
  };
  assert.match(decide({}, [], withMac).skip, /alpha\.123 has a Mac build/);
  for (const status of ["queued", "in_progress", "pending"])
    assert.match(decide({ status, conclusion: null }).skip, new RegExp(`run 2 is ${status}`));
  assert.match(decide({ conclusion: "cancelled" }).skip, /was cancelled/);
  assert.equal(decide({ run_attempt: MAX_ATTEMPTS }).gaveUp, true);
  assert.equal(
    followUp({ latest, runs: [older], now: now + 40 * 24 * 60 * 60 * 1000 }).gaveUp,
    true,
  );
});

test("one Mac job tells from the run's jobs how far the other is", () => {
  const jobs = [
    { name: "mac", status: "completed", conclusion: "success" },
    { name: "mac-intel", status: "queued", conclusion: null },
  ];
  assert.equal(isReady(jobs, "mac"), true);
  assert.equal(isReady(jobs, "mac-intel"), false);
  assert.equal(isReady([neverStarted], "mac"), false);
  assert.equal(isQueued(jobs, "mac-intel"), true);
  assert.equal(isQueued(jobs, "mac"), false);
});

test("a build step runs to its own end unless the other build is ready", async () => {
  const exits = (code) => [process.execPath, "-e", `process.exit(${code})`];
  assert.equal(await runUnlessReady(exits(0), null), 0);
  assert.equal(await runUnlessReady(exits(3), null), 3);
  assert.equal(await runUnlessReady(exits(3), () => false, 5), 3);
  // An API that does not answer stops nothing.
  const fails = () => {
    throw new Error("502");
  };
  const slow = [process.execPath, "-e", "setTimeout(() => process.exit(4), 300)"];
  assert.equal(await runUnlessReady(slow, fails, 5), 4);
  await assert.rejects(runUnlessReady(["no-such-command-here"], null), /ENOENT/);
});

// Process groups are how it stops them, and Windows has none; only Macs run it.
test(
  "it stops the step and all it started",
  { skip: process.platform === "win32", timeout: 10_000 },
  async () => {
    // A shell whose child would hold on for a minute; its pid is the last line.
    const seen = join(mkdtempSync(join(tmpdir(), "ownbase-yield-")), "pid");
    const step = ["sh", "-c", `sleep 60 & echo $! > '${seen}'; wait`];
    let looks = 0;
    const ready = () => ++looks > 2 && existsSync(seen);
    assert.equal(await runUnlessReady(step, ready, 50), "yielded");
    const pid = Number(readFileSync(seen, "utf8"));
    // Dead, or dead and not yet collected by whoever took it over.
    const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout;
    assert.match(state.trim(), /^(Z.*)?$/);
  },
);
