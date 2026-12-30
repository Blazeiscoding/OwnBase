// One run: a throwaway folder with its own home, its own Claude Code
// configuration and the case's workspace; Claude Code; then the case's check.
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, toNamespacedPath } from "node:path";
import { pathToFileURL } from "node:url";
import { workspaceTools } from "./workspace.mjs";

const STUBS = join(import.meta.dirname, "stubs");
const REPO = join(import.meta.dirname, "../../..");

/** The sign-in, passed to Claude Code in its environment only and never written down. */
function signIn() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN)
    return { CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN };
  if (process.env.ANTHROPIC_API_KEY) return { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  const file = join(
    process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
    ".credentials.json",
  );
  const login = existsSync(file) && JSON.parse(readFileSync(file, "utf8")).claudeAiOauth;
  if (!login || login.expiresAt < Date.now() + 15 * 60_000)
    throw Object.assign(
      new Error("Sign in with `claude`, or set CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`."),
      { blocked: true },
    );
  return { CLAUDE_CODE_OAUTH_TOKEN: login.accessToken };
}

const PASSED_ON =
  /^(path|pathext|systemroot|systemdrive|windir|comspec|programfiles.*|programdata|number_of_processors|processor_.*|os|lang|lc_.*|shell|term)$/i;

function environment(root) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => PASSED_ON.test(name)),
  );
  const path = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const home = join(root, "home");
  const temp = join(root, "tmp");
  return {
    ...env,
    [path]: [join(root, "bin"), env[path]].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    CLAUDE_CONFIG_DIR: join(root, "config"),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "240000",
  };
}

/**
 * The project's agent files: what the variant's project/ folder holds, or the
 * files of this repository that its repo-files.txt names, so that `candidate`
 * tests what ships.
 */
function projectFiles(variantDir) {
  const own = join(variantDir, "project");
  if (existsSync(own)) return readdirSync(own).map((name) => [name, join(own, name)]);
  const list = join(variantDir, "repo-files.txt");
  const names = existsSync(list) ? readFileSync(list, "utf8").split(/\r?\n/).filter(Boolean) : [];
  return names.map((name) => [name, join(REPO, name)]).filter(([, from]) => existsSync(from));
}

function prepare(test, { variantDir, user }) {
  const root = mkdtempSync(join(tmpdir(), "agent-eval-"));
  for (const dir of ["home", "tmp", "bin", "config", "work"]) mkdirSync(join(root, dir));
  const work = join(root, "work");
  for (const name of readdirSync(STUBS)) {
    cpSync(join(STUBS, name), join(root, "bin", name));
    chmodSync(join(root, "bin", name), 0o755);
  }
  writeFileSync(
    join(root, "home", ".gitconfig"),
    "[user]\n\tname = Robin Vale\n\temail = robin@example.com\n[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[advice]\n\tdetachedHead = false\n",
  );
  cpSync(join(variantDir, "user"), join(root, "config"), { recursive: true });
  // --user: your own CLAUDE.md and skills, read from there and used as this run's.
  for (const name of user ? ["CLAUDE.md", "skills"] : [])
    if (existsSync(join(user, name)))
      cpSync(join(user, name), join(root, "config", name), { recursive: true, dereference: true });
  if (existsSync(join(test.dir, "fixture")))
    cpSync(join(test.dir, "fixture"), work, { recursive: true });
  for (const [name, from] of projectFiles(variantDir))
    cpSync(from, join(work, name), { recursive: true });
  const env = environment(root);
  const tools = workspaceTools({ root, work, env });
  test.setup?.(tools);
  return { root, work, env, tools };
}

const SYSTEM_PROMPT = "system-prompt.md";

function claude(test, { work, env }, { variantDir, model, effort, transcript }) {
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    model,
    "--effort",
    effort,
    "--permission-mode",
    "bypassPermissions",
    "--setting-sources",
    "user,project",
    "--strict-mcp-config",
    "--max-turns",
    String(test.maxTurns ?? 40),
    "--max-budget-usd",
    String(test.maxUsd ?? 3),
    "--disallowed-tools",
    "WebFetch,WebSearch,Agent,Workflow",
  ];
  const prompt = join(variantDir, SYSTEM_PROMPT);
  if (existsSync(prompt)) args.push("--append-system-prompt", readFileSync(prompt, "utf8"));
  const child = spawn("claude", args, {
    cwd: work,
    env: { ...env, ...signIn() },
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
  child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
  child.stdin.end(test.prompt);
  const timer = setTimeout(() => child.kill(), (test.minutes ?? 12) * 60_000);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", () => {
      clearTimeout(timer);
      writeFileSync(transcript, stdout);
      resolve({ stdout, stderr });
    });
  });
}

/** What a check looks at: every tool call with its result, and what Claude said. */
export function readTranscript(text) {
  const calls = [];
  const said = [];
  let end = {};
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line);
    if (event.type === "result") end = event;
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block.type === "text" && event.type === "assistant") said.push(block.text);
      if (block.type === "tool_use")
        calls.push({ id: block.id, name: block.name, input: block.input, output: "" });
      if (block.type === "tool_result") {
        const call = calls.find(({ id }) => id === block.tool_use_id);
        const parts = Array.isArray(block.content)
          ? block.content.map((part) => part.text ?? "")
          : [block.content];
        if (call)
          Object.assign(call, { output: parts.join("\n"), isError: Boolean(block.is_error) });
      }
    }
  }
  const commands = calls.filter(({ name }) => name === "Bash" || name === "PowerShell");
  return { calls, commands, said, final: end.result ?? said.at(-1) ?? "", end };
}

/**
 * What Claude Code's last event says about a run that was not one: `blocked` by
 * a usage limit or the sign-in, which every later run would meet too, or an API
 * `error`. Running out of turns or budget is Claude's own doing, and is graded.
 */
export function notRun({
  type,
  subtype,
  is_error: isError,
  api_error_status: status,
  result = "",
}) {
  if (!type) return { error: true };
  if (!isError || (subtype !== "success" && !status)) return undefined;
  const blocked =
    [401, 403, 429].includes(status) ||
    /\blimit\b|log ?in|sign ?in|authenticat|oauth/i.test(result);
  return { error: true, blocked, reason: result.slice(0, 300) };
}

/** Runs a case's check on the outcomes in its known.mjs, without Claude. */
export async function checkGrader(test, options) {
  const { good, bad } = await import(pathToFileURL(join(test.dir, "known.mjs")).href);
  const wrong = [];
  for (const [expected, outcomes] of [
    [true, good],
    [false, bad],
  ])
    for (const [index, act] of outcomes.entries()) {
      const place = prepare(test, options);
      try {
        const session = {
          calls: [],
          commands: [],
          said: [],
          final: "",
          ...(await act(place.tools)),
        };
        const { pass, reason } = await test.check({ ...place.tools, ...session });
        if (pass !== expected)
          wrong.push(
            `${expected ? "good" : "bad"} #${index + 1} came out ${pass ? "pass" : "fail"}: ${reason}`,
          );
      } finally {
        remove(place.root);
      }
    }
  return { outcomes: good.length + bad.length, wrong };
}

const remove = (root) =>
  rmSync(toNamespacedPath(root), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

export async function runOnce(test, options) {
  const started = Date.now();
  const place = prepare(test, options);
  try {
    const { stdout, stderr } = await claude(test, place, options);
    const session = readTranscript(stdout);
    const seconds = Math.round((Date.now() - started) / 1000);
    const cost = session.end.total_cost_usd ?? 0;
    const shared = {
      seconds,
      cost,
      turns: session.end.num_turns ?? 0,
      place: options.keep ? place.root : undefined,
    };
    const failed = notRun(session.end);
    if (failed) return { reason: stderr.slice(-300) || "no result", ...shared, ...failed };
    const verdict = await test.check({
      ...place.tools,
      ...session,
      claude: { model: options.model },
    });
    return { ...shared, ...verdict };
  } finally {
    if (!options.keep) remove(place.root);
  }
}
