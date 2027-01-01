<!-- The title is what the release notes list for this change: one plain sentence about what changed for someone using OwnBase. -->

## What changes

<!-- What someone using OwnBase will notice, then what changed underneath. -->
<!-- If it may stop an existing setup from starting, put a "Before you update:" line in a commit message (CONTRIBUTING.md). -->

## Checked

<!-- What you ran and what you looked at, and anything left for later. -->

- [ ] `pnpm format:check` passes
- [ ] New runtime files have an atlas entry (the Atlas workflow rebuilds the page after the merge)

If something on screen changes, check these too.
[CONTRIBUTING.md](https://github.com/Blazeiscoding/OwnBase/blob/main/CONTRIBUTING.md) says how.

- [ ] It opens in the right place: a side panel to read beside the conversation, a dialog for a short task, the settings window for settings
- [ ] It works from the keyboard, Escape closes it, and focus goes back to what opened it
- [ ] Focus is visible on everything that takes it
- [ ] Looked at in Onyx and White, and axe in a real browser is clean in both
- [ ] It works 390 px wide and on a touch screen
- [ ] Empty, loading and failed states say what is going on
- [ ] No submit button is disabled until the form is filled in
- [ ] No Refresh button on data the socket keeps current
