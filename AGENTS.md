# Working on OwnBase

[CONTRIBUTING.md](CONTRIBUTING.md) has the commands, the checks and the interface rules, [docs/CI.md](docs/CI.md) what CI runs. This file has what an agent gets wrong without being told.

## Where to work

Several sessions use this checkout at once, and each may have its own branch and unfinished files in it. A branch you did not create this session, or a change you did not make, belongs to one of them.

Before your first edit, run `git status -sb`. Unless you are already in a worktree made for your task, make one and do everything there:

```bash
git worktree add .claude/worktrees/<name> -b <branch> main   # origin/main where there is a remote
```

Leave the shared checkout as you found it: its branch, its files, its stashes. Stage the files you changed by name; `git add -A` takes someone else's along.

## Python on Windows

Python prints in cp1252 there and dies with `UnicodeEncodeError` on any character outside it, such as an arrow or an emoji. Run it as `python -X utf8`, every time. `PYTHONIOENCODING` and `PYTHONUTF8` are no substitute: `python -I` ignores them.

## Writing to the person

This goes for every reply, not only for documents. Start with the answer or the result, then what the person needs to know or decide, in plain sentences and short paragraphs. Bold labels with a colon ("**Tests:** all pass") read as a form, so write the sentence instead ("All 12 tests pass."). A list is for things that are a list, such as files, steps or options, and its items are sentences too. Separate thoughts with a full stop or a comma, not a dash. Name things the way the person did, and explain a name you made up before using it.
