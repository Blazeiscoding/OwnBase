# Agent evals

Failures that kept coming back in real agent sessions on OwnBase, rebuilt as small cases. Each runs Claude Code itself (`claude -p`) in a throwaway workspace, with the instructions, skills and settings it would have, and checks what it did. All names and content are invented.

Not part of CI: every run uses a Claude account. It needs `claude`, Git and Node 24. The `python-*` cases can only fail on Windows.

## Run

```bash
node evals/agent/run.mjs                                    # every case, both variants, 5 runs each
node evals/agent/run.mjs --case 'report-*' --variant candidate --runs 3
node evals/agent/run.mjs --split "held out"
node evals/agent/run.mjs --user ~/.claude                   # with your own CLAUDE.md and skills
node evals/agent/run.mjs --resume 2031-05-04T10-20-30       # finish a round that stopped
node evals/agent/run.mjs --check-graders                    # no Claude: do the checks judge right?
```

The other options are `--model` (claude-opus-5-6), `--effort` (high), `--jobs` (3, the most) and `--keep`, which leaves the workspaces in place. A run costs about $0.10 to $0.40 at API prices and takes 10 to 80 seconds. It stops at a usage limit and keeps what it has.

It ends with a table of passes by case, and writes `results.json` and every transcript to `results/`, which Git ignores.

## Edit

A case is a folder in `cases/`:

- `case.mjs` has the prompt, the setup and the check. `check` gets what Claude ran (`commands`, `calls`), its last message (`final`), and `git`, `run`, `read` and `exists` in the workspace, and returns `{ pass, reason }`. Mark it `tuned` if instructions are written against it, or `held out` if it only tells whether they carry over.
- `fixture/`, if there, is what the workspace starts with.
- `known.mjs` has outcomes the check must call good and bad.

A variant is a folder in `variants/`. `user/` is what sits in `~/.claude`: `CLAUDE.md`, `skills/`, `settings.json`. `project/` is what sits in the repository: `AGENTS.md`, `CLAUDE.md`, `.claude/`. `system-prompt.md`, if there, is added to the system prompt. `baseline` is how things were when the failures happened. `candidate` has a `repo-files.txt` instead of `project/`, so it always tests this repository's own agent files. To try an idea, copy a variant, change one thing and run both.

## Isolation

Each run gets its own home, temporary folder and `CLAUDE_CONFIG_DIR`, so it reads and writes none of your settings, memory or sessions. Your sign-in goes to Claude Code in an environment variable, `CLAUDE_CODE_OAUTH_TOKEN`, and is never written down. `gh`, `curl` and `wget` are stand-ins (`lib/stubs/`), Git may only reach local folders, npm is offline and the web tools are off. This is not a sandbox: Claude runs without permission prompts, so only add prompts you would run yourself.
