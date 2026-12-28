/**
 * Decides whether a release needs to run the unit and browser tests again, or
 * whether the merged pull request's Checks run already ran them on exactly
 * this commit's files. The Release workflow's plan job runs it.
 *
 *   node scripts/release-tested.mjs            for the run it is in
 *   node scripts/release-tested.mjs <sha>...   what it would say of commits on main
 *
 * It writes `tests=skip` or `tests=repeat` to $GITHUB_OUTPUT. Any doubt, and
 * any error, is `repeat`; so are a version tag and a run by hand.
 *
 * Checks tests the merge GitHub makes of main and the pull request's head,
 * and the API does not say which merge that was: a run names only the head.
 * What a run prints or uploads could say, but a pull request writes that
 * itself. So the files are worked out from facts it cannot write: when main's
 * tip, as the run began, was already part of the head, merging the two gives
 * the head's own files, and the release may go on if its files are those too.
 * That holds for any older main as well, should GitHub have used one. Main's
 * tip comes from GitHub's log of pushes, the head's files from git. And the
 * same files hold the workflow, so the Checks that ran is main's own.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const CHECKS = "ci.yml";
/** Checks' one job that tests nothing, and is skipped on a fork's pull request. */
const NOT_A_TEST = "clean-up";
/** For a push logged a little after a run it came before. */
const SLACK_MS = 60_000;

const doubt = (why) => {
  throw new Error(why);
};

/** The one merged pull request that made `sha` on main. */
async function mergedPull(get, sha) {
  const pulls = (await get(`commits/${sha}/pulls?per_page=100`)).filter(
    (pull) => pull.merged_at && pull.merge_commit_sha === sha && pull.base.ref === "main",
  );
  if (pulls.length !== 1) doubt(`${pulls.length} pull requests were merged as this commit`);
  const [pull] = pulls;
  if (!pull.head.repo) doubt(`#${pull.number}'s repository is gone`);
  // A run does not say which pull request it was for. Another one from the
  // same branch, or this one while it was to merge elsewhere, would have
  // tested a merge with something other than main.
  const owner = pull.head.repo.owner.login;
  const siblings = await get(
    `pulls?state=all&head=${encodeURIComponent(`${owner}:${pull.head.ref}`)}&per_page=100`,
  );
  if (siblings.some((one) => one.number !== pull.number && one.head.sha === pull.head.sha))
    doubt(`#${pull.number} is not the only pull request of its head`);
  const events = await get(`issues/${pull.number}/events?per_page=100`);
  if (events.length === 100) doubt(`#${pull.number} has too many events to read`);
  if (events.some(({ event }) => /base/.test(event)))
    doubt(`#${pull.number}'s base branch was changed`);
  return pull;
}

/** The newest Checks run of `pull`'s head, if every job in it succeeded. */
async function passedRun(get, pull) {
  const { workflow_runs } = await get(
    `actions/workflows/${CHECKS}/runs?event=pull_request&head_sha=${pull.head.sha}&per_page=100`,
  );
  const [run] = workflow_runs
    .filter(
      (one) =>
        one.event === "pull_request" &&
        one.head_sha === pull.head.sha &&
        one.head_branch === pull.head.ref &&
        one.head_repository?.full_name === pull.head.repo.full_name,
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (!run) doubt(`#${pull.number} has no Checks run on its last commit`);
  if (run.status !== "completed" || run.conclusion !== "success")
    doubt(`Checks run ${run.id} is ${run.status}, ${run.conclusion}`);
  // The latest attempt lists every job, those it did not rerun as well.
  const { total_count, jobs } = await get(
    `actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
  );
  const tests = jobs.filter((job) => !(job.name === NOT_A_TEST && job.conclusion === "skipped"));
  if (tests.length === 0 || jobs.length !== total_count)
    doubt(`Checks run ${run.id} lists ${jobs.length} of ${total_count} jobs`);
  const bad = tests.find((job) => job.status !== "completed" || job.conclusion !== "success");
  if (bad) doubt(`${bad.name} in Checks run ${run.id} ended as ${bad.conclusion}`);
  return run;
}

/**
 * Main's tip at `time`, or the first after it within the slack, walking back
 * from `parent`, main's tip before the merge. Each push has to start where
 * the one before it ended, so a gap in the log is noticed.
 */
async function mainAt(get, time, parent) {
  const pushes = await get("activity?ref=refs%2Fheads%2Fmain&per_page=100");
  let tip = parent;
  for (const push of pushes.slice(pushes.findIndex((one) => one.after === parent))) {
    if (push.after !== tip) break;
    if (!["push", "pr_merge", "merge_queue_merge"].includes(push.activity_type))
      doubt(`main was changed by a ${push.activity_type}`);
    if (Date.parse(push.timestamp) <= time + SLACK_MS) return tip;
    tip = push.before;
  }
  return doubt("GitHub's log does not say where main was when Checks ran");
}

/**
 * The Checks run that tested the files of `sha`, a commit on main, and its
 * pull request. Throws, saying why, when there is none or it is not certain.
 * @param get reads a path of the repository's REST API
 */
export async function testedBy(get, sha) {
  const pull = await mergedPull(get, sha);
  const [run, commit, head] = await Promise.all([
    passedRun(get, pull),
    get(`git/commits/${sha}`),
    get(`git/commits/${pull.head.sha}`),
  ]);
  if (!commit.tree.sha || commit.tree.sha !== head.tree.sha)
    doubt(`main had files #${pull.number} was not tested with`);
  const main = await mainAt(get, Date.parse(run.created_at), commit.parents[0]?.sha);
  const { status, behind_by } = await get(`compare/${main}...${pull.head.sha}?per_page=1`);
  if (!["ahead", "identical"].includes(status) || behind_by !== 0)
    doubt(`#${pull.number} was behind main when Checks ran, so it tested other files`);
  return { run: run.id, attempt: run.run_attempt, pull: pull.number, tree: commit.tree.sha };
}

/**
 * `{ tests: "skip" | "repeat", why }` for a run of the Release workflow.
 * @param env the run's own environment
 */
export async function decide(get, { GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_SHA: sha }) {
  // Checks runs beside this one, on the same merge, and nothing is published.
  if (event === "pull_request") return { tests: "skip", why: "Checks runs them beside this run" };
  if (event !== "push" || ref !== "refs/heads/main")
    return { tests: "repeat", why: "a tag or a run by hand runs everything" };
  try {
    const { run, attempt, pull, tree } = await testedBy(get, sha);
    return {
      tests: "skip",
      why: `Checks run ${run} (attempt ${attempt}) of #${pull} passed on these files, tree ${tree}`,
    };
  } catch (error) {
    // One line, since the workflow command ends at the first line break.
    return { tests: "repeat", why: String(error?.message ?? error).replace(/\s+/g, " ") };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const repo = process.env.GITHUB_REPOSITORY ?? "Blazeiscoding/OwnBase";
  const get = async (path) =>
    JSON.parse(
      execFileSync("gh", ["api", `repos/${repo}/${path}`], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 30_000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  const commits = process.argv.slice(2);
  const main = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" };
  for (const sha of commits) {
    const { tests, why } = await decide(get, { ...main, GITHUB_SHA: sha });
    console.log(`${sha.slice(0, 8)} ${tests}: ${why}`);
  }
  if (commits.length === 0) {
    const { tests, why } = await decide(get, process.env);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tests=${tests}\n`);
    console.log(`::notice::Unit and browser tests: ${tests}. ${why}.`);
  }
}
