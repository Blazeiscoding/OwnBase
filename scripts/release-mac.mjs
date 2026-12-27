/**
 * Decides when a release may go out without its Mac build, and when to try
 * for that build again. GitHub sometimes has no free Mac runner: a job then
 * waits 15 minutes and ends with no step run. So `mac`, on Apple silicon, and
 * `mac-intel` make the same build side by side, and the first to have it
 * stops the other (the `stop-mac` and `stop-mac-intel` jobs).
 *
 *   node scripts/release-mac.mjs gate                  the Release workflow's mac-gate job
 *   node scripts/release-mac.mjs follow [--dry-run]    release-mac-follow.yml, every few hours
 *   node scripts/release-mac.mjs yield <job> <cmd...>  runs a build step, and stops it once
 *                                                      <job> succeeded; "" never stops it
 *   node scripts/release-mac.mjs queued <job>          whether <job> still waits for a runner
 *
 * `gate` writes `mac=built` or `mac=missing` to $GITHUB_OUTPUT, and as `from`
 * the job whose build it is, or fails, and then nothing is released. Only a Mac job that never got a runner may be
 * missing, and it is told from the job itself, never from its result alone:
 * "cancelled" is also what a person's cancel and a time-out leave.
 *
 * `follow` reruns the newest Release run from main while the newest release
 * has no Mac build. In full, never only its failed jobs: a run deletes its
 * own artifacts at its end, so a partial rerun finds no installers.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { LATEST, MAC_IMAGE } from "./release-feed.mjs";

/** What GitHub writes on a job it found no hosted runner for. */
const NO_RUNNER = "The job was not acquired by Runner of type hosted even after multiple attempts";

/**
 * How `needs` gives a job that may never have got a runner. GitHub calls it
 * "abandoned" there and "cancelled" in the API (run 51101225719), and documents
 * neither, so both are taken; the job itself then decides.
 */
const MAY_LACK_RUNNER = ["abandoned", "cancelled"];

/** The jobs that repeat Checks' tests, which plan may say to skip (release-tested.mjs). */
const REPEATS = ["unit", "browser"];

/** The job that makes the Mac build on an Intel Mac beside `mac`. */
const INTEL = "mac-intel";

/** The job that stops `mac` once `mac-intel` has its build, and the other way round. */
const STOPS = ["stop-mac", "stop-mac-intel"];

/** Why `job` was not simply left without a runner, or null when it was. */
function ranOrStopped(job, annotations) {
  const name = job.name;
  if (job.status !== "completed" || job.conclusion !== "cancelled")
    return `the ${name} job is ${job.status}, ${job.conclusion}, not cancelled for want of a runner`;
  if (!Array.isArray(job.steps) || job.steps.length > 0 || job.runner_id || job.runner_name)
    return `the ${name} job got a runner`;
  // One failure and no other: a person's cancel, a newer run's and a time-out
  // each write their own.
  const failures = annotations.filter((one) => one.annotation_level === "failure");
  if (failures.length !== 1 || failures[0].message.trim() !== NO_RUNNER)
    return `the ${name} job does not say it never got a runner, but ${JSON.stringify(failures.map((one) => one.message))}`;
  return null;
}

/** Why the one job called `name` in `jobs` was not left without a runner, or null when it was. */
function lackedRunner(name, jobs, annotations) {
  const found = jobs.filter((job) => job.name === name);
  if (found.length !== 1) return `this attempt lists ${found.length} ${name} jobs`;
  return ranOrStopped(found[0], annotations);
}

/**
 * Whether the release goes on, and with a Mac build or not:
 * `{ mac: "built", from: <job> }`, `{ mac: "missing", from: "none" }`, or
 * `{ refused: why }`.
 * A job that repeats Checks' tests may be skipped, but only on plan's word;
 * for any other reason, or with any other result, it stops the release.
 * @param needs the workflow's `needs` context: each job's result and outputs
 * @param jobs this attempt's jobs, as the REST API lists them
 * @param annotations the mac job's annotations
 * @param intelAnnotations the mac-intel job's annotations
 * @param tagged the version tags already on this commit
 */
export function macGate({
  needs,
  event,
  ref,
  jobs = [],
  annotations = [],
  intelAnnotations = [],
  tagged = [],
}) {
  // A tag and a run by hand run every test, whatever plan says.
  const main = event === "push" && ref === "refs/heads/main";
  const tested =
    (main || event === "pull_request") &&
    needs.plan?.result === "success" &&
    needs.plan.outputs?.tests === "skip";
  for (const [name, { result }] of Object.entries(needs)) {
    if (name === "mac" || name === INTEL || STOPS.includes(name) || result === "success") continue;
    if (tested && result === "skipped" && REPEATS.includes(name)) continue;
    return { refused: `${name} ended as ${result}` };
  }
  const result = needs.mac?.result;
  if (result === "success") return { mac: "built", from: "mac" };
  if (!MAY_LACK_RUNNER.includes(result)) return { refused: `the mac job ended as ${result}` };
  const intel = needs[INTEL]?.result;
  // stop-mac runs only after a mac-intel that made its build, and its start is
  // what ended a mac job still queued or running, so that one was not cancelled
  // by a person or a time-out.
  const [stopMac] = STOPS;
  if (intel === "success")
    return needs[stopMac]?.result === "success"
      ? { mac: "built", from: INTEL }
      : { refused: `${stopMac} ended as ${needs[stopMac]?.result}` };
  const why = lackedRunner("mac", jobs, annotations);
  if (why) return { refused: why };
  if (!MAY_LACK_RUNNER.includes(intel)) return { refused: `the ${INTEL} job ended as ${intel}` };
  // A pull request publishes nothing; it only proves this path.
  if (event !== "pull_request" && !main)
    return { refused: "only a release from main may go out without its Mac build" };
  // A rerun is there to bring the Mac build, not a second release without it.
  if (tagged.length > 0)
    return { refused: `${tagged.join(", ")} was already released from this commit` };
  const whyIntel = lackedRunner(INTEL, jobs, intelAnnotations);
  return whyIntel ? { refused: whyIntel } : { mac: "missing", from: "none" };
}

/** Whether the build `name` makes is there, so the same one elsewhere is needless. */
export const isReady = (jobs, name) =>
  jobs.some((job) => job.name === name && job.conclusion === "success");

/** Whether `name` still waits for a runner. */
export const isQueued = (jobs, name) =>
  jobs.some((job) => job.name === name && job.status === "queued");

/**
 * Runs a build step, and stops it once `ready` says another job has the build.
 * Resolves with the step's exit code, or "yielded". An answer that does not
 * come is no answer: the build goes on. Without `ready` it only runs the step.
 */
export async function runUnlessReady([command, ...args], ready, everyMs = 10_000) {
  // A process group of its own, so that what the command started stops too.
  const child = spawn(command, args, {
    stdio: "inherit",
    detached: ready !== null,
    env: childEnv(),
  });
  const ended = new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", (code) => done(code ?? 1));
  });
  while (ready) {
    const code = await Promise.race([ended, sleep(everyMs, "look", { ref: false })]);
    if (code !== "look") return code;
    try {
      if (!ready()) continue;
    } catch {
      continue;
    }
    process.kill(-child.pid, "SIGKILL");
    await ended;
    return "yielded";
  }
  return ended;
}

/** The build runs project code, which has no use for the token the looking needs. */
function childEnv() {
  const { GH_TOKEN: _token, ...rest } = process.env;
  return rest;
}

/** Attempts a run may have before the follower stops: about 30 hours of them. */
export const MAX_ATTEMPTS = 10;
/** GitHub reruns a run for 30 days, and at most 50 times. */
const MAX_AGE_MS = 29 * 24 * 60 * 60 * 1000;

/**
 * The run to rerun for a Mac build, `{ rerun: id }`, or `{ skip: why }`.
 * @param latest dl.ownbase.site/latest.json, which names the newest release
 * @param runs Release runs from pushes and by hand, as the REST API lists them
 */
export function followUp({ latest, runs, now }) {
  if (Object.keys(latest.files).some((name) => MAC_IMAGE.test(name)))
    return { skip: `${latest.tag} has a Mac build` };
  const busy = runs.find((run) => run.status !== "completed");
  if (busy) return { skip: `run ${busy.id} is ${busy.status}` };
  const [newest] = runs
    .filter((run) => run.event === "push" && run.head_branch === "main")
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (!newest) return { skip: "there is no Release run from main" };
  // A Mac job without a runner leaves its run "failure"; only a person, or a
  // newer run, leaves one "cancelled".
  if (newest.conclusion === "cancelled") return { skip: `run ${newest.id} was cancelled` };
  if (newest.run_attempt >= MAX_ATTEMPTS)
    return { skip: `run ${newest.id} has had ${newest.run_attempt} attempts`, gaveUp: true };
  if (now - Date.parse(newest.created_at) > MAX_AGE_MS)
    return { skip: `run ${newest.id} is too old for GitHub to rerun`, gaveUp: true };
  return { rerun: newest.id };
}

const api = (path) =>
  JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));

/** The version tags on a commit, the annotated ones by the commit they name. */
function tagsOn(sha) {
  return execFileSync("git", ["ls-remote", "--tags", "origin", "refs/tags/v*"], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => line.split("\t"))
    .filter(([commit]) => commit === sha)
    .map(([, name]) => name.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""));
}

/** This attempt's jobs. */
const jobsOf = (env) =>
  api(
    `repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}/jobs?per_page=100`,
  ).jobs;

async function yieldTo(env, name, command) {
  const code = await runUnlessReady(command, name === "" ? null : () => isReady(jobsOf(env), name));
  if (code !== "yielded") process.exit(code);
  console.log(`The ${name} job has the same build ready, so this one stops here.`);
  appendFileSync(env.GITHUB_ENV, "YIELDED=true\n");
}

async function gate(env) {
  const facts = {
    needs: JSON.parse(env.NEEDS),
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
  };
  if (!MAY_LACK_RUNNER.includes(facts.needs.mac?.result)) return macGate(facts);
  facts.tagged = tagsOn(env.GITHUB_SHA);
  const repo = `repos/${env.GITHUB_REPOSITORY}`;
  let answer;
  // The job's end and its annotation can reach the API a little after this
  // job starts, so a refusal is looked at twice more.
  for (let look = 0; look < 3; look++) {
    if (look > 0) await sleep(10_000);
    const jobs = jobsOf(env);
    const notes = (name) => {
      const job = jobs.find((one) => one.name === name);
      return job ? api(`${repo}/check-runs/${job.id}/annotations?per_page=100`) : [];
    };
    answer = macGate({
      ...facts,
      jobs,
      annotations: notes("mac"),
      intelAnnotations: notes(INTEL),
    });
    if (!answer.refused) break;
  }
  return answer;
}

async function follow(env, dryRun) {
  const response = await fetch(LATEST, { redirect: "error" });
  if (!response.ok) throw new Error(`${LATEST} answered ${response.status}`);
  const runs = ["push", "workflow_dispatch"].flatMap(
    (event) =>
      api(
        `repos/${env.GITHUB_REPOSITORY}/actions/workflows/release.yml/runs?event=${event}&per_page=50`,
      ).workflow_runs,
  );
  const answer = followUp({ latest: await response.json(), runs, now: Date.now() });
  if (answer.gaveUp)
    console.log(
      `::warning::The newest release has no Mac build, and ${answer.skip}. The next change to the app tries again.`,
    );
  else if (answer.skip) console.log(`Nothing to do: ${answer.skip}.`);
  else {
    console.log(`The newest release has no Mac build: rerunning run ${answer.rerun} in full.`);
    if (!dryRun)
      execFileSync("gh", ["run", "rerun", String(answer.rerun), "--repo", env.GITHUB_REPOSITORY], {
        stdio: "inherit",
      });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, flag, ...rest] = process.argv.slice(2);
  try {
    if (command === "gate") {
      const answer = await gate(process.env);
      if (answer.refused) throw new Error(`Not releasing: ${answer.refused}.`);
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `mac=${answer.mac}\nfrom=${answer.from}\n`);
      console.log(
        answer.mac === "built"
          ? `The Mac build is there, from ${answer.from}.`
          : "::warning::GitHub had no free Mac runner, so this release goes on without its Mac build.",
      );
    } else if (command === "follow") await follow(process.env, flag === "--dry-run");
    else if (command === "yield") await yieldTo(process.env, flag, rest);
    else if (command === "queued")
      appendFileSync(process.env.GITHUB_OUTPUT, `queued=${isQueued(jobsOf(process.env), flag)}\n`);
    else {
      console.error(
        "usage: release-mac.mjs gate|follow [--dry-run]|yield <job> <command>|queued <job>",
      );
      process.exit(2);
    }
  } catch (error) {
    // One line, since the workflow command ends at the first line break.
    const text = String(error instanceof Error ? error.message : error).replace(/\s+/g, " ");
    console.error(`::error::${text}`);
    process.exit(1);
  }
}
