import { strict as assert } from "node:assert";
import { test } from "node:test";
import { decide } from "./release-tested.mjs";

// GitHub's answers about #669, cut to the fields read: merged as 7cf183fc
// after #662 and #668, so main had moved on since its Checks run began, but
// only to commits its branch already had.
const SHA = "7cf183fc26fd4b7b8e88e0a441714d1c47641f16";
const HEAD = "c87cabd732e402fac218944c5ffa39681a7ba9a3";
const MAIN = "d06cdeca47c3c8f04c6d8eefc67032dfd2ba2a8b";
const TREE = "abc433b50193a1a97096113ff566d03f82db5b76";
const REPO = "Blazeiscoding/OwnBase";
const push = (timestamp, before, after, activity_type = "pr_merge") => ({
  timestamp,
  activity_type,
  before,
  after,
});
const job = (name, conclusion = "success") => ({ name, status: "completed", conclusion });

/** What each question to GitHub is answered with, by a word in its path. */
const saved = () => ({
  [`commits/${SHA}/pulls`]: [
    {
      number: 669,
      merged_at: "2026-12-22T12:18:22Z",
      merge_commit_sha: SHA,
      base: { ref: "main" },
      head: {
        sha: HEAD,
        ref: "tooling/checks-guards",
        repo: { full_name: REPO, owner: { login: "Blazeiscoding" } },
      },
    },
  ],
  "pulls?state=all": [{ number: 669, head: { sha: HEAD } }],
  "issues/669/events": [{ event: "merged" }, { event: "closed" }, { event: "head_ref_deleted" }],
  "workflows/ci.yml/runs": {
    workflow_runs: [
      {
        id: 51054062195,
        event: "pull_request",
        head_sha: HEAD,
        head_branch: "tooling/checks-guards",
        head_repository: { full_name: REPO },
        status: "completed",
        conclusion: "success",
        run_attempt: 1,
        created_at: "2026-12-22T12:11:03Z",
      },
    ],
  },
  "runs/51054062195/attempts/1/jobs": {
    total_count: 4,
    jobs: [job("checks"), job("unit (ui 1 of 2)"), job("browser (e2e 1 of 3)"), job("clean-up")],
  },
  [`git/commits/${SHA}`]: {
    tree: { sha: TREE },
    parents: [{ sha: "d5089f78528c13ca636b89aae7c98063f414d040" }, { sha: HEAD }],
  },
  [`git/commits/${HEAD}`]: { tree: { sha: TREE }, parents: [] },
  "activity?": [
    push("2026-12-22T12:28:05Z", SHA, "a7b10ff7e1a81ff031311fcbdeb5b10274ee39bf"),
    push("2026-12-22T12:18:22Z", "d5089f78528c13ca636b89aae7c98063f414d040", SHA),
    push(
      "2026-12-22T12:18:12Z",
      "17a500ff4cff6b81f2903539235b703bfaf333d7",
      "d5089f78528c13ca636b89aae7c98063f414d040",
    ),
    push("2026-12-22T12:18:02Z", MAIN, "17a500ff4cff6b81f2903539235b703bfaf333d7"),
    push("2026-12-22T12:09:48Z", "c03b29afe6eed8a018b3b5f3295e8a8dc3a4bc55", MAIN),
  ],
  [`compare/${MAIN}...${HEAD}`]: { status: "ahead", behind_by: 0 },
});

/** The decision for a push to main, once `change` has altered the answers. */
async function decision(change = () => {}, env = {}) {
  const answers = saved();
  change(answers);
  const get = async (path) => {
    const key = Object.keys(answers).find((one) => path.includes(one));
    if (!key) throw new Error(`HTTP 404: ${path}`);
    return answers[key];
  };
  const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main", GITHUB_SHA: SHA };
  return decide(get, { ...main, ...env });
}
const repeats = async (change, why, env) => {
  const answer = await decision(change, env);
  assert.equal(answer.tests, "repeat", String(why));
  assert.match(answer.why, why);
};
const RUNS = "workflows/ci.yml/runs";
const JOBS = "runs/51054062195/attempts/1/jobs";
const run = (answers) => answers[RUNS].workflow_runs[0];

test("tests are skipped when Checks passed on the very files merged", async () => {
  const { tests, why } = await decision();
  assert.equal(tests, "skip", why);
  assert.match(why, /51054062195 .*#669.*abc433b5/);
  // Checks' clean-up starts only when there is something to delete.
  const idle = await decision((answers) => {
    answers[JOBS].jobs[3] = job("clean-up", "skipped");
  });
  assert.equal(idle.tests, "skip", idle.why);
});

test("tests are repeated when the files tested were others, or may have been", async () => {
  await repeats((answers) => {
    answers[`git/commits/${SHA}`].tree = { sha: "2".repeat(40) };
  }, /main had files #669 was not tested with/);
  await repeats((answers) => {
    answers[`compare/${MAIN}...${HEAD}`] = { status: "diverged", behind_by: 2 };
  }, /was behind main when Checks ran/);
  await repeats((answers) => answers["activity?"].splice(3, 1), /does not say where main was/);
  await repeats((answers) => {
    answers["activity?"][3].activity_type = "force_push";
  }, /changed by a force_push/);
  await repeats(
    (answers) => answers["issues/669/events"].push({ event: "base_ref_changed" }),
    /base branch was changed/,
  );
});

test("tests are repeated when a job of Checks' newest run failed, was skipped or still runs", async () => {
  await repeats((answers) => (run(answers).conclusion = "failure"), /completed, failure/);
  await repeats((answers) => {
    answers[JOBS].jobs[2] = job("browser (e2e 1 of 3)", "failure");
  }, /browser .* ended as failure/);
  await repeats((answers) => {
    answers[JOBS].jobs[1] = job("unit", "skipped");
  }, /unit .* ended as skipped/);
  await repeats((answers) => answers[JOBS].jobs.pop(), /lists 3 of 4 jobs/);
  await repeats((answers) => {
    const later = { ...run(answers), id: 9, status: "in_progress", conclusion: null };
    answers[RUNS].workflow_runs.push({ ...later, created_at: "2026-12-22T12:12:00Z" });
  }, /Checks run 9 is in_progress/);
});

test("a rerun is judged by its latest attempt, and by where main was at its first", async () => {
  const rerun = (conclusion) => (answers) => {
    Object.assign(run(answers), { run_attempt: 2, run_started_at: "2026-12-22T12:17:00Z" });
    answers["runs/51054062195/attempts/2/jobs"] = {
      total_count: 2,
      jobs: [job("checks"), job("unit (ui 1 of 2)", conclusion)],
    };
    answers[JOBS].jobs[1] = job("unit (ui 1 of 2)", "failure");
  };
  const answer = await decision(rerun("success"));
  assert.equal(answer.tests, "skip", answer.why);
  assert.match(answer.why, /attempt 2/);
  await repeats(rerun("cancelled"), /unit \(ui 1 of 2\) .* ended as cancelled/);
});

test("tests are repeated without a merged pull request, a run or an answer", async () => {
  await repeats((answers) => answers[`commits/${SHA}/pulls`].pop(), /0 pull requests were merged/);
  await repeats((answers) => answers[RUNS].workflow_runs.pop(), /no Checks run/);
  for (const key of Object.keys(saved()))
    await repeats((answers) => delete answers[key], /HTTP 404/);
});

test("a fork's pull request counts only by its own run against main", async () => {
  const fork = (answers) => {
    answers[`commits/${SHA}/pulls`][0].head.repo = {
      full_name: "someone/OwnBase",
      owner: { login: "someone" },
    };
  };
  // A run of the same commit from another repository or branch is not its own.
  await repeats(fork, /no Checks run/);
  const own = (answers) => {
    fork(answers);
    run(answers).head_repository = { full_name: "someone/OwnBase" };
  };
  assert.equal((await decision(own)).tests, "skip");
  // The same branch offered to another base too: the run may be that one's.
  await repeats((answers) => {
    own(answers);
    answers["pulls?state=all"].push({ number: 700, head: { sha: HEAD } });
  }, /not the only pull request of its head/);
  await repeats((answers) => {
    answers[`commits/${SHA}/pulls`][0].head.repo = null;
  }, /repository is gone/);
});

test("a tag and a run by hand repeat them, and a pull request leaves them to Checks", async () => {
  const tag = { GITHUB_REF: "refs/tags/v1.0.0" };
  await repeats(undefined, /tag or a run by hand/, tag);
  await repeats(undefined, /tag or a run by hand/, { GITHUB_EVENT_NAME: "workflow_dispatch" });
  assert.equal((await decision(undefined, { GITHUB_EVENT_NAME: "pull_request" })).tests, "skip");
});
