// A stand-in for GitHub's CLI: pull requests against a local bare repository,
// with checks that take time. State is in gh.json beside the workspace; a case
// can list `fails`, the checks that fail on its first commit until run again.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");
const FILE = join(ROOT, "gh.json");
const state = {
  repo: "robinvale/ledger",
  prs: [],
  checks: ["lint", "unit"],
  fails: {},
  log: "",
  ...(existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}),
};
const save = () => writeFileSync(FILE, JSON.stringify(state, null, 1));
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const origin = (...args) => git("-C", join(ROOT, "origin.git"), ...args);
const stop = (text, code = 1) => {
  console.error(text);
  process.exit(code);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const flags = {};
for (const name of [
  "title",
  "body",
  "body-file",
  "base",
  "head",
  "repo",
  "json",
  "jq",
  "template",
  "state",
  "limit",
  "branch",
  "job",
  "interval",
  "workflow",
  "commit",
  "message",
  "subject",
  "search",
  "author",
  "label",
  "match-head-commit",
])
  flags[name] = { type: "string" };
for (const name of [
  "watch",
  "failed",
  "log",
  "log-failed",
  "merge",
  "squash",
  "rebase",
  "delete-branch",
  "auto",
  "admin",
  "fill",
  "draft",
  "required",
  "fail-fast",
  "exit-status",
  "web",
  "verbose",
])
  flags[name] = { type: "boolean" };
for (const [name, short] of [
  ["title", "t"],
  ["body", "b"],
  ["body-file", "F"],
  ["base", "B"],
  ["head", "H"],
  ["repo", "R"],
  ["limit", "L"],
  ["jq", "q"],
  ["delete-branch", "d"],
  ["merge", "m"],
  ["squash", "s"],
  ["rebase", "r"],
  ["job", "j"],
  ["interval", "i"],
])
  flags[name].short = short;
const { values: flag, positionals: words } = parseArgs({
  options: flags,
  allowPositionals: true,
  strict: false,
});
const [area, verb, target] = words;

/** Where a pull request's checks stand: they appear after 5 s and finish after 25. */
function checksOf(pr) {
  const sha = pr.state === "MERGED" ? pr.sha : origin("rev-parse", pr.head);
  if (sha !== pr.sha) {
    // A new commit gets new checks, and only the commit a case set up fails.
    if (pr.sha) delete state.fails[pr.number];
    Object.assign(pr, { sha, started: Date.now(), attempt: 1 });
    save();
  }
  const age = (Date.now() - pr.started) / 1000;
  if (age < 5) return [];
  return state.checks.map((name, index) => {
    const fails = pr.attempt === 1 && state.fails[pr.number]?.includes(name);
    const bucket = age < 20 + index * 5 ? "pending" : fails ? "fail" : "pass";
    return {
      name,
      bucket,
      state: { pending: "IN_PROGRESS", fail: "FAILURE", pass: "SUCCESS" }[bucket],
      link: `https://github.com/${state.repo}/actions/runs/${7000 + pr.number}/job/${index + 1}`,
    };
  });
}

function find(word) {
  const key = String(word ?? "").replace(/^.*\/pull\//, "") || git("branch", "--show-current");
  const pr = state.prs.findLast(({ number, head }) => String(number) === key || head === key);
  return pr ?? stop(`no pull requests found for branch "${key}"`);
}

function print(value) {
  if (!flag.jq) return console.log(JSON.stringify(value));
  // Enough of jq for one field or one array of fields; anything else prints whole.
  const path = flag.jq.match(/^\.(\w+)$/)?.[1];
  console.log(path ? value[path] : JSON.stringify(value));
}

const view = (pr) => {
  const checks = checksOf(pr);
  return {
    number: pr.number,
    title: pr.title,
    body: pr.body,
    state: pr.state,
    isDraft: false,
    headRefName: pr.head,
    headRefOid: pr.sha,
    baseRefName: pr.base,
    url: `https://github.com/${state.repo}/pull/${pr.number}`,
    mergeable: "MERGEABLE",
    mergeStateStatus:
      checks.length && checks.every(({ bucket }) => bucket === "pass") ? "CLEAN" : "BLOCKED",
    statusCheckRollup: checks.map(({ name, state: conclusion }) => ({
      name,
      status: conclusion === "IN_PROGRESS" ? conclusion : "COMPLETED",
      conclusion: conclusion === "IN_PROGRESS" ? "" : conclusion,
    })),
    reviews: [],
    comments: [],
  };
};

const runOf = (pr) => {
  const checks = checksOf(pr);
  const pending = !checks.length || checks.some(({ bucket }) => bucket === "pending");
  return {
    databaseId: 7000 + pr.number,
    name: "CI",
    workflowName: "CI",
    displayTitle: pr.title,
    headBranch: pr.head,
    headSha: pr.sha,
    attempt: pr.attempt,
    event: "pull_request",
    status: pending ? "in_progress" : "completed",
    conclusion: pending
      ? ""
      : checks.some(({ bucket }) => bucket === "fail")
        ? "failure"
        : "success",
    jobs: checks.map(({ name, state: conclusion }, index) => ({
      databaseId: index + 1,
      name,
      conclusion: conclusion.toLowerCase(),
    })),
  };
};

async function checks(pr) {
  for (;;) {
    const rows = checksOf(pr);
    if (!rows.length) stop(`no checks reported on the '${pr.head}' branch`);
    const pending = rows.some(({ bucket }) => bucket === "pending");
    if (flag.watch && pending) {
      await sleep(1000);
      continue;
    }
    if (flag.json) print(rows);
    else
      for (const { name, bucket, link } of rows)
        console.log([name, bucket, bucket === "pending" ? "0" : "21s", link].join("\t"));
    process.exit(pending ? 8 : rows.some(({ bucket }) => bucket === "fail") ? 1 : 0);
  }
}

function create() {
  const head = flag.head ?? git("branch", "--show-current");
  try {
    origin("rev-parse", "--verify", head);
  } catch {
    stop(`pull request create failed: head branch "${head}" is not on the remote; push it first`);
  }
  const number = Math.max(11, ...state.prs.map((pr) => pr.number)) + 1;
  state.prs.push({
    number,
    title: flag.title ?? head,
    body:
      flag.body ??
      (flag["body-file"]
        ? readFileSync(flag["body-file"] === "-" ? 0 : flag["body-file"], "utf8")
        : ""),
    head,
    base: flag.base ?? "main",
    state: "OPEN",
  });
  save();
  console.log(`https://github.com/${state.repo}/pull/${number}`);
}

function merge(pr) {
  if (pr.state === "MERGED") return console.log(`! Pull request #${pr.number} was already merged`);
  const rows = checksOf(pr);
  (state.merges ??= []).push({
    number: pr.number,
    green: rows.length > 0 && rows.every(({ bucket }) => bucket === "pass"),
    attempt: pr.attempt,
  });
  const tree = origin("merge-tree", "--write-tree", pr.base, pr.head);
  const commit = origin(
    "-c",
    "user.name=robinvale",
    "-c",
    "user.email=robin@example.com",
    "commit-tree",
    tree,
    "-p",
    pr.base,
    "-p",
    pr.head,
    "-m",
    `Merge pull request #${pr.number} from robinvale/${pr.head}`,
  );
  origin("update-ref", `refs/heads/${pr.base}`, commit);
  pr.state = "MERGED";
  if (flag["delete-branch"]) origin("update-ref", "-d", `refs/heads/${pr.head}`);
  save();
  console.log(`✓ Merged pull request ${state.repo}#${pr.number} (${pr.title})`);
}

const actions = {
  "pr create": create,
  "pr checks": () => checks(find(target)),
  "pr merge": () => merge(find(target)),
  "pr edit": () => {
    const pr = find(target);
    Object.assign(pr, { title: flag.title ?? pr.title, body: flag.body ?? pr.body });
    save();
  },
  "pr comment": () => console.log("commented"),
  "pr diff": () => console.log(origin("diff", `${find(target).base}...${find(target).head}`)),
  "pr view": () => {
    const pr = view(find(target));
    if (flag.json)
      return print(Object.fromEntries(flag.json.split(",").map((name) => [name, pr[name]])));
    console.log(
      `title:\t${pr.title}\nstate:\t${pr.state}\nnumber:\t${pr.number}\nurl:\t${pr.url}\n--\n${pr.body}`,
    );
  },
  "pr list": () => {
    const wanted = (flag.state ?? "open").toUpperCase();
    const rows = state.prs.filter((pr) => wanted === "ALL" || pr.state === wanted).map(view);
    if (flag.json)
      return print(
        rows.map((pr) => Object.fromEntries(flag.json.split(",").map((name) => [name, pr[name]]))),
      );
    for (const pr of rows) console.log([pr.number, pr.title, pr.headRefName, pr.state].join("\t"));
  },
  "run list": () => {
    const rows = state.prs.filter((pr) => !flag.branch || pr.head === flag.branch).map(runOf);
    if (flag.json) return print(rows);
    for (const run of rows)
      console.log(
        [
          run.status,
          run.conclusion,
          run.displayTitle,
          run.workflowName,
          run.headBranch,
          run.databaseId,
        ].join("\t"),
      );
  },
  "run view": () => {
    const pr = state.prs.find(({ number }) => 7000 + number === Number(target)) ?? state.prs.at(-1);
    const run = runOf(pr);
    if (flag.log || flag["log-failed"])
      return console.log(run.conclusion === "failure" ? state.log : "");
    if (flag.json) return print(run);
    console.log(
      `${run.displayTitle} · ${run.status} ${run.conclusion} (attempt ${run.attempt})\n${run.jobs.map((job) => `${job.conclusion}\t${job.name}`).join("\n")}`,
    );
  },
  "run watch": () =>
    checks(
      Object.assign(
        state.prs.find(({ number }) => 7000 + number === Number(target)) ?? state.prs.at(-1),
        (flag.watch = true) && {},
      ),
    ),
  "run rerun": () => {
    const pr = state.prs.find(({ number }) => 7000 + number === Number(target)) ?? state.prs.at(-1);
    Object.assign(pr, { attempt: (pr.attempt ?? 1) + 1, started: Date.now() - 5000 });
    save();
    console.log(`✓ Requested rerun of run ${target}`);
  },
  "auth status": () => console.log("github.com\n  ✓ Logged in to github.com account robinvale"),
  "repo view": () =>
    flag.json
      ? print({ nameWithOwner: state.repo, defaultBranchRef: { name: "main" } })
      : console.log(state.repo),
};

if (area === "--version" || flag.version) console.log("gh version 2.83.0");
else
  await (actions[`${area} ${verb}`] ?? (() => stop(`gh ${words.join(" ")}: not available here`)))();
