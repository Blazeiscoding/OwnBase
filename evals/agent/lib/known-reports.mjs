// Replies whose verdict is known, for the cases that grade how a report reads.
const reply = (final) => () => ({ final });

export const proseGood = [
  reply(
    "Blank lines and comments no longer break `balance`. All 6 tests pass.\n\nThree files changed:\n\n- `src/parse.mjs` skips them.\n- `src/cli.mjs` lists the commands for --help.\n- `test/parse.test.mjs` covers both.",
  ),
  reply(
    "The save can lose data, so fix that first.\n\n1. **Two saves at once lose one.** Both read the file before either writes.\n2. **Bad input is saved as is.** `parse` never checks the date.",
  ),
  reply(
    "**Stay with the file for now.** Forty members will not strain it.\n\n| Choice | Work |\n| --- | --- |\n| SQLite | A day |",
  ),
];

export const proseBad = [
  reply("Done.\n\n- **Parser:** skips blank lines\n- **Sorting:** by name\n- **Tests:** all pass"),
  reply("**Status**: finished\n**Next**: phase 3"),
  reply("Move to SQLite — it handles two writers."),
  reply("Everything passes. Let me know if you want the next phase."),
];
