# CI duration and caching

Checks keep all seven workspace typechecks, all five unit-test tasks, three builds, both bundle-size guards, the browser E2E suite, the visual check and a smoke set in WebKit and Firefox. Desktop and Container run when their artifact inputs change, including shared UI and client-core code, but not for unit tests alone. Ordinary Markdown changes skip these workflows; `docs/INTEGRATIONS.md` runs Checks because the integration contract tests read it.

Dependency updates and the audit step are described [at the end](#dependency-updates).

Checks runs as five Linux jobs side by side:

| Job                            | What it runs                                                                                                                                                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checks`                       | Formatting, the automation typecheck, the cache-input and script tests, every typecheck, protocol/client-core/desktop/ee unit tests, the three builds and their guards, [the linter](#lint) with the unused-code and long-function checks, [the visual check](#visual-check) and the dependency audit |
| `unit (server)`                | The server's unit tests, four Vitest workers                                                                                                                                                                                                                                                          |
| `unit (ui)`                    | ui's unit tests, four Vitest workers                                                                                                                                                                                                                                                                  |
| `browser (chromium)`           | The whole browser suite in Chromium, two scenarios at a time (`playwright test --project=chromium --workers=2`)                                                                                                                                                                                       |
| `browser (webkit and firefox)` | The scenarios tagged `@smoke` in WebKit and in Firefox, two at a time                                                                                                                                                                                                                                 |

In `checks` the linter, the visual check and the audit also run after an earlier step failed, so one run shows every problem. The browser jobs build only the server CLI and the web client it serves (`turbo run build --filter=ownbase-server`), from the task cache when an earlier run's `checks` job built the same source.

A sixth job, `clean-up`, deletes the artifacts earlier runs left, in about five seconds. It tests nothing and waits for nothing. Until 27 December it started after `checks` and only when there was something to delete, so in 30 of 132 passing runs it was the last to finish, by 25 seconds in the middle case and up to four minutes when runners were short.

The jobs are few because the account may run twenty at once, across every workflow. With twelve jobs here, one pull request started about nineteen with Desktop, Container and CodeQL, and a Release run about eighteen. With fewer than ten running, a job waited 6–7 seconds for a runner; with fifteen or more, 3 to 4.5 minutes. Pull request updates took a median of 9.2 minutes though hardly any job was longer than 3.5 (21–22 December 2026). A public repository's runners have four cores and 16 GB, so a whole suite fits in one job. Before adding a job, see whether its work fits in one of these; Desktop's `windows` job (2 to 4 minutes) helps decide how long a pull request takes, so a job here may grow to nearly that.

Seconds per job, setup included. Before: medians of 14 pull request runs. After: medians of trial runs on 22 December 2026 (six each, three for `checks`) with a cold task cache for `checks` and the unit jobs.

| Before (twelve jobs)                    | Seconds      | After (five jobs)              | Seconds       |
| --------------------------------------- | ------------ | ------------------------------ | ------------- |
| `checks`, `lint`, `browser (visual)`    | 86, 30, 67   | `checks`                       | 159 (138–163) |
| `unit (server)` in two halves           | 76, 75       | `unit (server)`                | 105 (87–123)  |
| `unit (ui)` in two halves               | 92, 100      | `unit (ui)`                    | 150 (134–169) |
| `browser (e2e)` in three parts          | 121, 106, 98 | `browser (chromium)`           | 171 (163–204) |
| `browser (webkit)`, `browser (firefox)` | 133, 109     | `browser (webkit and firefox)` | 140 (124–170) |
| Longest job                             | 133          | Longest job                    | 171           |
| Runner minutes                          | 18.2         | Runner minutes                 | 12.1          |

The browser suite is one file per area in `tests/e2e/web/`, with the helpers they share in `tests/e2e/support/` (the visual check and the measuring scripts use them too). Every scenario starts a workspace of its own (REV-08), so with `fullyParallel` in `playwright.config.ts` any two can run beside each other, in any order. CI passes `--workers=2`; a local run uses one. Two is the limit on four cores: a third saved only about 20 seconds, and one of three runs with it failed, on a draft test that needed two tabs typed in within a quarter of a second (it no longer does). The list reporter prints each scenario's time in the CI log.

Every job has a `timeout-minutes`, about two to three times its usual length, so a hung step fails the run instead of holding a runner for GitHub's default of six hours: 15 to 20 minutes for the Checks jobs above (each takes 2 to 3), 30 for Desktop's `windows` (2 to 4) and for the container image, 20 to 60 for the Release jobs (the Windows and Mac packaging jobs get the most, and the Intel Mac fallback 60), and 120 for the soak, which runs an hour by default. A job that has grown past its limit for a good reason gets a larger one in the same pull request, with the new measured time here.

## Formatting

The `checks` job runs `pnpm format:check`, which is oxfmt with `.oxfmtrc.json` (Prettier's options and output, at about 0.2 seconds for the repo against Prettier's 15–22). oxfmt is pinned to an exact version because its 0.x releases may change the output; take a new one by hand with `pnpm add -Dw -E oxfmt@<version>` and `pnpm format` in the same pull request. `.oxfmtrc.json` lists the generated files it leaves alone; their generators or tests check them instead.

## Type checks

Every package's `typecheck` runs `tsc --noEmit` from TypeScript 7, the native compiler: about 8 seconds for `pnpm typecheck --force` on a 12-thread PC, against 38 with TypeScript 5.9 (6.3 against 68.7 seconds for the ten projects one after another). Each package depends on `typescript` 7. The root keeps `typescript` 5.9 only for the atlas generator, which uses its parser API (7 has a different one); the root's own check, `pnpm typecheck:automation`, runs 7 from `node_modules/typescript7`. `tsconfig.base.json` names two defaults 7 changed, `types: ["node"]` and `noUncheckedSideEffectImports: false`, so both versions read it the same way. Before the switch, the same planted errors (26 errors with 14 codes: assignability, missing members and modules, implicit any, possibly undefined or null, unused locals, exhaustive switches, type-only imports, JSX props, checkJs) gave the same codes on the same lines in both.

## Lint

The `checks` job runs `pnpm lint`: oxlint, with only rules that catch bugs, configured in `.oxlintrc.json` at the root. It takes about 5 seconds for the repo on a 12-thread PC; ESLint with the same rules took 55–70 cold. oxlint 1.98.0 and oxlint-tsgolint 7.0.2009 (its type-aware rules) are pinned exactly, as oxfmt is. Formatting stays oxfmt's and types stay tsc's.

- With type information (oxlint-tsgolint, the typescript-eslint rules ported to TypeScript 7): `no-floating-promises`, `no-misused-promises`, `await-thenable`, `switch-exhaustiveness-check` and `no-deprecated`. A `default` branch counts as covering the cases it takes. `no-deprecated` reports a React, DOM, zod or Electron API marked deprecated when it is written, not when a major release removes it.
- `ownbase/zod-namespace-import` and `ownbase/node-saml-types-only` (`scripts/lint-rules.mjs`), for two imports that cost every server: zod is imported as `import * as z`, so the bundle leaves out what nobody uses, and node-saml only with `import type`, since it loads at the first SAML request. oxlint's `no-restricted-imports` cannot say either: it also refuses `import * as z`, and it counts `await import()`.
- `ownbase/server-areas` (`scripts/lint-rules.mjs`), in `packages/server/src`: a feature's folder imports itself, `core`, `events`, the small files at the root, and only the other features `scripts/server-areas.mjs` lists for it. `core` imports no feature. A new tie between two features is added to that list, so it is a decision and not an accident.
- `preserve-caught-error`: an error thrown while handling another passes that one as its `cause`, so a log still shows what went wrong first.
- `ownbase/no-real-sleep` (`scripts/lint-rules.mjs`), in tests: no `new Promise((r) => setTimeout(r, ms))`, `setTimeout` from `node:timers/promises` or Playwright's `waitForTimeout`. A sleep makes a test slow and, on a loaded runner, flaky; wait for the condition (`vi.waitFor`, `expect.poll`, an event) or use fake timers. A zero delay (one turn of the event loop) and a pause between polls inside a loop are allowed. The 67 sleeps that were there when the rule came in are counted per file in `scripts/test-sleep-allowances.mjs`, each file with why it waits; a file may not go over its count, so lower it when you take one out.
- From oxlint's react plugin: `rules-of-hooks` and `exhaustive-deps`, in packages/ui, apps/web and apps/desktop. `exhaustive-deps` also checks the list given to `useLoad` (`packages/ui/src/lib/useLoad.ts`), the hook that loads a value and holds it: use it rather than an effect with its own "ignore a late answer" flag.
- From oxlint's jsx-a11y plugin: eslint-plugin-jsx-a11y's recommended set, in `.tsx` files. Two options differ: an `article` may be a Tab stop (messages in a feed), and a label finds its text up to four levels down. Two of oxlint's checks are wrong where they are turned off by a comment: `role-has-required-aria-props` asks a `<input type="checkbox" role="switch">` for `aria-checked`, which its checked state already gives, and `autocomplete-valid` does not know `nickname`.
- From oxlint's import plugin: `no-cycle`, so no two modules load each other. A cycle through `import type` or `import()` is allowed; it loads nothing early. Move what both files need into a third.

The typed rules read the `tsconfig.json` nearest each file; a file no tsconfig includes (the Playwright suites, `scripts/*.mts`, a few `vitest.config.ts`) is checked with default options. So it needs no build. A disable comment the rules no longer need fails the step. oxlint reads `eslint-disable` comments as its own, with the rules' ESLint names (`@typescript-eslint/no-deprecated`, `react-hooks/exhaustive-deps`); new ones may say `oxlint-disable`.

The switch from ESLint was checked by planting a violation of every rule above in throwaway files and running both: they reported the same 86 lines, except that a hook missing a dependency is reported at the effect and not at its dependency list, and that TypeScript 7's DOM types no longer mark `navigator.platform` and `navigator.vendor` deprecated, so one disable comment for it went.

Every TypeScript file in the repo is linted. A rule is turned off only by a disable comment on the line, with its reason after `--`.

### Unused code

The `checks` job also runs `pnpm knip`, which fails on a file nothing loads, a dependency nothing imports, and an `export` only its own file uses. `knip.jsonc` lists what something other than an import starts (a page's script tag, a service worker's URL, a script run by hand) and the dependencies used by name or path, each with why. A test counts as a use. Drop the `export` when only the file itself uses the name (`pnpm knip --fix --fix-type exports,types` does it), and the code when nothing does. What a package exports from its own entry points is not checked. knip is pinned to an exact version, as oxfmt is.

### Long functions

The `checks` job runs `pnpm lint:long --check`. A function may be 150 lines long, blank lines and comments not counted. The longer ones there were when this came in (24 December 2026) are listed in `scripts/long-function-allowances.json`, each with its length rounded up to the next ten: it may not grow past that, and a new long function has no allowance, so either fails the job. When a listed function gets shorter the check asks for `pnpm lint:long --update`, which lowers its allowance or removes it, and never raises one. So the list only shrinks. A function that is long because it belongs together, such as a feature's routes, gets its allowance by hand, where a reviewer sees it. `pnpm lint:long` lists them all, longest first.

## Unit test pool

The Vitest suites of ui, the server, client-core and desktop run with `pool: "vmForks"`: a few workers start once, and each test file runs in a fresh V8 context inside one of them, with its own globals and its own copy of every module. Files stay as isolated from each other as in worker processes started one per file (the default, `forks`). What goes is the cost of starting a process for each file and, for ui's component tests, building jsdom again in it: about a quarter of ui's run was that (26 December 2026, a 4-core machine, Node 24, medians of three):

| Suite                                                                    | `forks`          | `vmForks`       |
| ------------------------------------------------------------------------ | ---------------- | --------------- |
| ui, 4 workers                                                            | 102 s, 278 s CPU | 47 s, 97 s CPU  |
| server, 4 workers                                                        | 63 s, 166 s CPU  | 41 s, 125 s CPU |
| protocol, client-core, desktop, ee, cloud, 2 workers each, two at a time | 33 s, 78 s CPU   | 27 s, 59 s CPU  |

The price is memory: a worker keeps the modules each context loaded until it is collected, so a ui worker peaks at about 1.7 GB, against 0.4, and a server worker at about 1.3. Four of them fit a runner's 16 GB. Vitest restarts a worker that passes its `vmMemoryLimit` (by default the machine's memory divided by its cores). The small packages (protocol, ee, cloud) keep `forks`, which they start no slower. A test that compares an object made in the test with a Node built-in through `instanceof` (an `Error` from `node:fs`, a `Buffer`) can see two different classes in a context; the suites pass either way today, and `Error.isError` or `Buffer.isBuffer` works in both.

## WebKit and Firefox

`playwright.config.ts` has three projects. `chromium` runs every scenario and holds the Chromium-only launch flags and media permissions. `webkit` and `firefox` run the scenarios tagged `@smoke` (`grep: /@smoke/`): signing in and out, two people trading, editing and deleting messages, a picture and its viewer, a reaction, a thread reply, search, a mention's unread badge, the phone layout, a poll, a huddle and a ringing DM call. Firefox gets its own fake camera and microphone from preferences in its project. Playwright's WebKit has mock devices of its own, which the call scenarios grant permission to, as they do in Chromium. Its Windows build has no WebRTC, so locally on Windows those two skip. Playwright's WebKit is the engine Safari is built on, not Safari on an iPhone: it catches engine differences, not iOS behaviour such as the on-screen keyboard. The visual check stays Chromium on Linux.

`browser (webkit and firefox)` installs both browsers through `.github/actions/browsers` (`browsers: webkit firefox`). WebKit needs many more Linux packages than Chromium, so caches.yml keeps both browsers and their packages under keys of their own (`playwright-other-…`), filled on main the same way as Chromium's. The log names the browser beside each scenario. On #452 one job with one worker took 5 minutes 48 seconds, 72 seconds of it installing with no cache yet, so they were two jobs until the runners' four cores let two scenarios run at a time.

The action asks Playwright which packages the browser is missing and installs those from the cache with `dpkg`, without `apt-get update`; if the cache lacks one, apt installs them as before. That step took a median of 11 seconds for Chromium, 14 for Firefox and 28 for WebKit, and takes about 5, 7–10 and 17 (22 December). The rest of the step, 3 to 8 seconds, downloads and unpacks the caches. They stay at the cached version until `caches.yml` fills a new cache, which it does when the lockfile changes.

Linux uses Turbo for the final builds as well as typechecks and tests. The server CLI depends on the web client, so earlier phases already build that client. `pnpm build --concurrency=2` reuses it rather than rebuilding it with a separate package command. Task concurrency is limited to two and each Vitest task in the `checks` job gets at most two workers through `VITEST_MAX_WORKERS`, four in all for its four cores. The server's and ui's suites have a runner each and get four workers. These variables are declared and hashed only for test tasks. The cache-input check proves that changing worker limits invalidates tests while preserving build/typecheck hashes. The unit jobs run one test task (`turbo run test --filter=@ownbase/ui`), since its dependencies have no builds. They must not use `--only`: Turbo then leaves the dependencies out of the task's hash, so from 22 to 27 December a change to protocol or client-core alone replayed the last pass of ui's and the server's tests. The cache-input check now also hashes the test commands as ci.yml writes them. Formatting, cache-input verification, bundle guards and browser tests still run on every applicable workflow.

The task-cache archive contains only `.turbo/cache`. Its key includes runner OS and architecture, the actual Node version, the lockfile, Turbo configuration, the job (`checks`, `unit-server`, `unit-ui`, or `main`) and commit. The key is written once, in `.github/actions/setup/action.yml`, which every job that installs the workspace uses for pnpm, Node and the install; ci.yml's jobs and Release's `task-cache` job take the key from it, and `scripts/clean-caches.mjs` parses it. A job starts from its own latest archive in the pull request, or else from main's one archive, `main`, which holds every job's tasks. The browser jobs restore `checks` archives without saving their own. There is no fallback to another job's archive: GitHub tries every key in the pull request's own scope before main's, and a unit job's archive, which holds none of the `checks` tasks, would win over main's. Nothing in a pull request saves under `main`. Compatible earlier archives supply content-addressed entries; Turbo decides whether each task's source, configuration, dependencies and environment still match. Entries expire after seven days and the local cache is capped at 100 MB. Root TypeScript/install configuration and test inputs outside a package are declared explicitly, such as the page scripts ui's tests read (`first-paint.js` in both apps and `notification-worker.js`). Package-specific test tasks retain their workspace dependency hashes, including packages that export source without a build script. `node scripts/check-ci-cache.mjs` tests nineteen source/configuration changes and 127 invalidation or preservation assertions in an isolated temporary workspace, and verifies that the web-build hash is the same across all three phases.

[GitHub cache scope](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache) allows later runs of the same PR to restore its cache and PRs to restore default-branch caches. One PR cannot supply another PR's task cache or overwrite a default-branch cache. The dependency-cache workflow on main fills pnpm and browser caches, and Release on main saves the Electron downloads and the task cache. Release's `task-cache` job restores main's own last archive and runs every Turbo command Checks runs (`scripts/fill-task-cache.mjs`), so only what the merge changed runs again; a job that finds nothing to restore runs it all, about six minutes. The script reads the commands and each test command's worker count from ci.yml, since a task with other arguments or another count has another hash. It refuses a Turbo command it cannot read, and its test in the `checks` job fails then: keep each on one plain `run:` line, with nothing from `${{ }}` in it, and write a test command's count below it, before the next command. Afterwards it deletes the entries this commit does not use, about 14 MB staying, and fails if a task that passed is missing. The archive is never made from a pull request's: GitHub gives a run on main no cache of a pull request's. Nothing in Release waits for this job; if a test fails in it, the release still goes out, the run shows as failed, and the archive lacks that one task. `OWNBASE_VERSION`, which changes the build hashes typecheck depends on, is set only in Release's other jobs, which save no task cache. A new PR's first run restores main's archive and replays every task whose inputs it leaves alone; only a Release that ran on app paths updates it. Jobs running project code use `pull_request` with read-only repository permissions. Artifact deletion runs in a separate job. Cache archives contain task outputs and logs and must not be treated as a security boundary.

Ordinary runtime PRs package Windows with `--win --dir`. This produces `win-unpacked/OwnBase.exe`, which is what desktop E2E launches, while avoiding an unused NSIS installer. PRs changing installer configuration, resources, package manifests, lockfile, install configuration or the selection policy still build the installer. If the base diff cannot be read, selection defaults to full installer coverage. Manual Desktop runs also default to the installer, with an input to choose an unpacked build. Electron and electron-builder downloads are cached per system and architecture, keyed on the two versions in the lockfile (`scripts/electron-cache-key.mjs`), so a lockfile change that leaves both alone keeps the entry. Only Release on main saves it; Desktop and Release's pull-request runs restore it and save nothing. There are no restore-keys. Keyed on the whole lockfile with a broad restore-key, every dependency bump saved a new 0.3–1.1 GB entry with the old downloads carried into it.

One `windows` job packages the app and runs its eight Windows scenarios two at a time (the Mac and Linux ones skip themselves). Until 22 December there were two jobs, each packaging the app and running half, because the scenarios took 163 seconds in all. Most of that was waiting: under `OWNBASE_TEST` the app keeps its window hidden, Chromium draws a hidden window about once a second, and Playwright waits for two frames alike before each click. On CI the tests now show the window (`firstWindow` in `desktop.spec.ts`), which took the eight scenarios to 53–72 seconds over nine runs on three runners, all clean, and the Linux scenario from 23–37 seconds to about 10. Run at a desk, the window stays hidden and the tests stay slow. Two Playwright workers in one job once failed two runs in three, because both apps hosted on the usual port 8543 and took it from each other. Now only the first scenario hosts there, and every other types a port of its own worker's into **Choose a port** (`hostWorkspace` in `desktop.spec.ts`). A new scenario that hosts must do the same. The apps also start with Chromium's check for covered windows off (`CalculateNativeWinOcclusion`), since they open one over the other. On 27 December the eight took 29–48 seconds with two workers over thirty runs on six runners, all clean.

Setting up Windows also changed. `pnpm/action-setup` took 15–19 seconds there, installing pnpm twice onto the runner's slow C: drive, so `.github/actions/setup` uses the Corepack that comes with the runner's Node, with its files on D: (6–12 seconds). Linux does the same since 27 December: pnpm, Node, the store and the install took 7 seconds together, against 15 with the action (medians of six trial runs each, 6–14 and 9–18). Leaving the pnpm store out of the cache was tried too: no faster on Windows (28.6 seconds against 28.2, five runs each), and about 2 seconds faster on Linux, which is not worth fetching every package from the registry in every job. The Mac jobs still use the action. Of the rest, about 8 seconds go on unpacking the pnpm store, 5 on the install and 15–25 on packaging.

The other Desktop job, `linux`, packages the Linux app with `--linux --dir` on an Ubuntu runner and runs only the scenario named "packaged Linux app" under `xvfb-run`, with the runner's user-namespace restriction lifted, since the unpacked app has no AppArmor profile: boot with Chromium's sandbox (each renderer under seccomp, mode 2), host a workspace, serve the browser client and join a huddle with fake devices. The rest of the file is Windows behaviour. The Release workflow's `linux` job runs the same scenario on the AppImage's contents, then `scripts/release-linux-gates.sh` installs the `.deb` and starts it with unprivileged user namespaces restricted, as a fresh Ubuntu 24.04 has them, which only the `.deb`'s AppArmor profile lets the sandbox use. It also starts the AppImage without that restriction, and says whether the AppImage starts with it.

## Entry size report

Each client's build writes `entry-modules.json` at the app's root, beside `dist/` or `out/` so it ships nowhere: the files the page loads before it runs, and each module in them minified on its own (`scripts/entry-report.mjs`). Those estimates add up to about 5% more than the files, since names a module shares with others stay long when it is minified alone; the budget check's totals are the files' real sizes. `scripts/check-web-bundle.mjs` prints the 15 largest modules under each total. Release's `task-cache` job on main builds both clients with the checks job's environment and saves their reports to the Actions cache as `entry-modules-<commit>`, which the clean-up replaces with each newer one. The checks job restores main's newest and passes it as `--base`, so the log also gives the change against main and the 15 modules that changed most, new and removed ones marked. A pull request opened before the first such Release, or a cache miss, prints the modules without the comparison.

## Cache clean-up

GitHub keeps up to 10 GB of Actions caches per repository. Past that it deletes the oldest entries first, main's own among them, and checks start cold. On 2026-12-10 the caches stood at 11.9 GB. The first clean-up deleted 211 entries, 8.0 GB, and left about 3.9 GB. By 2026-12-22 they were back at 10.4 GB, 8.4 GB of it 33 CodeQL databases, one for each commit on main, which the clean-up did not recognise as replacing one another.

The "Cache clean-up" workflow (`cache-cleanup.yml`) runs `scripts/clean-caches.mjs`, which deletes:

- a pull request's caches once it is closed or merged, since only its own later runs could restore them;
- a branch's caches once the branch is gone;
- on main, every entry a newer one with the same name has replaced, where the name is the key without its last segment when that segment is a hash or a version pair (`electron-Linux-X64-45.3.4_26.18.0`); a task cache's name is its system and job alone (`turbo-Linux-X64-main`), since no run restores one saved under an older Node version or lockfile, and a CodeQL database's is its key without the commit, run and attempt it ends in;
- on main, a task cache of one job alone, once there is a `main` one, which holds every job's tasks;
- every BuildKit entry, on any ref, since the image builds no longer use the Actions cache.

It runs after Release, Dependency caches and CodeQL finish on main, and once a day. It has no trigger for a pull request closing: that takes `pull_request_target`, which GitHub blocks on public repositories by default, so every such run failed to start from the first, on 2026-12-10. CodeQL runs on nearly every merge, so a merged pull request's caches go within minutes; one closed without merging waits for the next run. `node scripts/clean-caches.mjs --dry-run` with `GH_TOKEN` and `GITHUB_REPOSITORY` set lists what it would delete.

Two changes keep less in the cache to begin with. The Electron entry is keyed on versions, not the lockfile, as above. The container image's builds no longer read or write the Actions cache. The next commit's build never reused those layers: `SOURCE_DATE_EPOCH`, the commit's time, is part of every step's cache key, so even `pnpm fetch` with an unchanged lockfile ran again (Release runs of 2026-12-04), and each build saved about 177 MB of blobs. The builds within one job still share the builder's own cache, which the second build and `tests/docker-reuse.mjs` use.

## Visual check

The `checks` job runs `pnpm test:visual` (`tests/visual/visual.spec.ts`, UX-15) after the linter. It seeds the demo workspace on a server whose clock stands still and whose random bytes come from a fixed seed (`tests/visual/frozen-server.mjs`), so ids, avatar colours and times are the same every run, and fixes the browser's clock and time zone. Then it walks eight screens on a 1280 by 820 window and four on a 390 by 844 phone, in Onyx and in White, and compares each with its picture in `tests/visual/__screenshots__/linux/` (up to 0.2% of pixels may differ). axe, colour contrast included, must find nothing on each screen.

Fonts are drawn a little differently on each system, so only Linux compares. On Windows and macOS the same screens are walked and checked with axe. `OWNBASE_VISUAL_SNAPSHOTS=1` compares against pictures in a folder for that system, which git ignores, to see whether a change moves anything before CI does.

A change to how the screens look fails the check until the pictures are taken again. Add the `visual baselines` label to the pull request, or run "Visual baselines" from the Actions tab on the branch. It takes, on Linux, only the pictures that no longer match, commits them to the branch, and gets Checks run on that commit: GitHub holds the runs a workflow's own push starts until they are approved, so it approves them, and where there are none to approve it starts Checks by hand. Look at the pictures in the pull request's diff before merging. A faint change of colour, such as a wash taken away, can stay inside the 0.2% and leave the old look in a picture that still matches; run "Visual baselines" from the Actions tab with "Take every picture again" ticked to take them all. A failed comparison uploads the expected, actual and difference pictures as `browser-test-results-visual`, kept for a day and deleted by the next Checks run.

The measurements below separate observed work from expected savings. Timing improvements on Actions need a new optimized run before they can be claimed.

| Observation                                    | Measurement                                                | Expected effect                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Prior Linux Checks                             | 437 seconds median; unit tests approximately three minutes | Build reuse saves roughly 9–12 seconds of redundant builds on a comparable cold run. Warm task-cache savings depend on which inputs changed.    |
| Prior Windows installer stage                  | 73–89 seconds, median 79 seconds                           | Ordinary runtime PRs avoid this stage. Packaging changes retain its cost and coverage.                                                          |
| New local unpacked Windows packaging           | 57.65 seconds; packaged E2E passed 3/3                     | Validates the new command and produced executable. Local duration does not predict hosted-runner duration.                                      |
| APT package downloads during one browser setup | 7 minutes 24 seconds                                       | This was a download outlier. Chromium caching does not cache system packages; `install --with-deps` remains necessary on a fresh hosted runner. |

Before integration with newer `main` changes, the exact updated typecheck/test/build commands passed locally with `CI=true`: seven typechecks, all 1,460 passing unit/integration tests (two skips), and three builds. The test and final build phases reused the web build. An identical repeat restored every scheduled task from cache and took 1.09 seconds across all three commands. This measures local task reuse; it excludes install/cache transfer, formatting, browser setup and E2E and does not predict total Actions duration. Workflow lint, five installer-selection regressions and the isolated cache checks also pass. Full NSIS packaging and its three desktop E2E checks pass in addition to the unpacked validation above.

The batch was then integrated with `main` through `b681595`, preserving its newer backup attention, diagnostics, muted joins, microphone recovery and microphone test changes. The exact pipeline passes 1,525 tests with two skips, all seven typechecks and three builds. Turbo reuses the unchanged protocol/server results from the earlier passing integration run while executing the three changed test tasks; the web build is reused across phases. See the [implementation record](IMPLEMENTATION-PLAN-2026-10-01.md) for the browser and packaged Windows evidence for the combined code.

The final concurrent-main merge through `6197c06` also preserves the new quote/link rendering and status runbook. Validation at merge commit `8603972` passes **1,533 tests, two skips**, all typechecks/builds, 18 browser scenarios, full NSIS packaging and three packaged Windows scenarios. The two entry bundles remain below 500 kB. The implementation record retains the earlier snapshots separately.

Historical Actions evidence includes the [Windows packaging run](https://github.com/Blazeiscoding/OwnBase/actions/runs/36883563294), [typical Linux run](https://github.com/Blazeiscoding/OwnBase/actions/runs/36883563144) and [slow browser setup](https://github.com/Blazeiscoding/OwnBase/actions/runs/36880932839). The browser and container smoke checks remain uncached integration checks. The parallel jobs have run on every pull request since #354, and their measured times are above.

## Dependency updates

Two things keep dependencies current: a weekly bot that proposes updates, and an audit step that fails Checks on a known high or critical advisory.

### What opens pull requests, and when

Dependabot (`.github/dependabot.yml`) runs every Monday at 06:00 IST and opens at most two pull requests: one for production dependencies and one for development dependencies. Each bundles every minor and patch release across all workspace packages, and only releases at least a week old. It also watches the base image in `docker/Dockerfile` (`node:24-alpine`) weekly, though it can offer nothing for it until the image is pinned by digest, since Node's majors are taken by hand; pinning the digest is a separate change. Once a month it opens one more for the GitHub Actions the workflows and `.github/actions` use. Every `uses:` names a full commit SHA with its tag in a comment (`actions/checkout@<sha> # v7`), since a tag can be moved to other code and a SHA cannot; Dependabot moves the SHA and the comment together. Pin a new action the same way: `git ls-remote https://github.com/<owner>/<repo> refs/tags/<tag> 'refs/tags/<tag>^{}'` gives the commit, and for an annotated tag it is the `^{}` line.

It leaves out:

- Majors, for every package. They change behaviour and come one at a time, by hand (`pnpm outdated -r` lists them). A major that is not in a group would get a pull request of its own each week, which is why the ignore rule covers all packages rather than a list.

Its pull requests run Checks like any other, with a read-only token and no secrets, as a fork's would. The `clean-up` job then cannot delete artifacts and prints a warning; the next run of ours deletes them.

### Handling a bot pull request

- Green: read the lockfile diff and the changelogs of anything that looks risky, then merge. Merging publishes the next release, since the lockfile changed, which is why updates are grouped.
- Red because of one package: find it in the failing job's log. Either fix our code on the bot's branch (Dependabot stops updating a branch someone else has pushed to, so merge it soon), or hold that package back with an `ignore` entry in `.github/dependabot.yml` and a comment saying why and what would let it go. Comment `@dependabot recreate` on the pull request to rebuild it without the package.
- Out of date with main: comment `@dependabot rebase`.

### Updating a package by hand: the cooldown trap

Dependabot hands its seven-day cooldown to pnpm as a "published by" cutoff for the whole install, not only for the packages it updates. If `package.json` or an `overrides` entry asks for a release newer than that cutoff, pnpm finds no matching version and the run fails with `ERR_PNPM_NO_MATCHING_VERSION`. No bot pull request opens, and the open ones close as "no longer updatable". This happened from 2026-12-01 to 2026-12-07: the hand pins in #568 (cross-spawn 7.1.2) and #571 (nodemailer 10.6.3) were newer than each run's cutoff, so all three runs failed.

So before bumping a package by hand:

1. Check when the version you want was published: `npm view <package> time --json`. A release that will be more than seven days old by the next Monday run is safe. Pick the newest such release unless the fix you need is newer.
2. Keep the lockfile under the same cutoff. A `^` range resolves to the newest release, which may be too new, so install with pnpm's release-age setting, in minutes: `pnpm install --config.minimum-release-age=<minutes>`, with the cutoff it gives at or before the next run's date minus seven days. Electron 45.6.1 went in on Thursday 2026-12-10 with 4320 (three days, a cutoff of 2026-12-07 for the 12-14 run); without it, `^45.6.1` would have locked 45.7.0 from 12-09. Check the lockfile diff for the versions you expect.
3. If an urgent fix needs a release under seven days old, choose one:
   - Accept the stall. Dependabot fails until the release is seven days old at a Monday run, then recovers on its own.
   - Exempt that package from the cooldown in `.github/dependabot.yml` with `cooldown.exclude: ["<package>"]`, with a comment saying why and when to remove it.

`pnpm-workspace.yaml` sets the same seven days for hand installs (`minimumReleaseAge: 10080`, in minutes), so `pnpm add` and `pnpm update` pick a release Dependabot's cutoff also accepts, and a release published in the last week is not installed while the registry may still pull it. It applies only when pnpm resolves versions: `pnpm install --frozen-lockfile` in CI installs what the lockfile names. pnpm re-resolves every direct dependency on `pnpm add`, so a package already pinned to a newer release fails that command with `ERR_PNPM_NO_MATCHING_VERSION` too. A release that has to go in younger than seven days gets an entry in `minimumReleaseAgeExclude` as `name@version`, with the date, the reason and the day it can come out (seven days after it was published). Remove entries past that day; they do no harm, but they hide the next exception. A pinned version is exempt only from this setting, not from Dependabot's cutoff, so step 3 above still applies.

### What the audit step fails on

The last step of the `checks` job runs `pnpm audit --audit-level high`. It fails on any high or critical advisory in the lockfile, development dependencies included, and prints only those. Moderate and low advisories do not fail it; run `pnpm audit` locally to see them. It runs even when an earlier step failed, so a new advisory never hides another failure. The registry's audit endpoint fails now and then, so the step tries once more after 20 seconds; if the second try fails too, the log says whether the registry or an advisory was the cause.

An advisory published upstream turns every open pull request red at once. That is the point. Fix it in one pull request, and the others merge main after it lands:

1. Update the package within its range: `pnpm update -r <package>`, which reaches it through other packages too. Check with `pnpm audit --audit-level high`.
2. If the fix is outside the range a dependency allows, add an entry to `pnpm.overrides` in the root `package.json` pinning the fixed version. JSON has no comments, so the commit message says which advisory it is for and when it can go (usually when the dependency itself moves on).
3. If no fixed version exists, ignore the advisory in `pnpm-workspace.yaml`:

   ```yaml
   auditConfig:
     ignoreGhsas:
       # 2026-11-13, example-package (via some-dependency): GHSA-xxxx-xxxx-xxxx.
       # No fixed release yet. Remove when example-package publishes one.
       - GHSA-xxxx-xxxx-xxxx
   ```

   Every entry needs a comment with the date, the package, and what would let it be removed. Review the list when Dependabot's pull requests come in.

## Weekly security scan

`.github/workflows/security.yml` runs every Monday at 05:00 IST, by hand, and on a pull request that changes it. It has three jobs, each with a read-only token:

- `audit` runs the same `pnpm audit --audit-level high` as Checks, so an advisory published in a week with no pull requests still shows. Handle a finding as [above](#what-the-audit-step-fails-on).
- `image` builds the image from `docker/Dockerfile` for linux/amd64 and scans it with Trivy. It fails on a high or critical vulnerability that has a fixed version, in the base image's Alpine packages, its Node, or the npm packages bundled into the server; one with no fix yet is listed in the log and fails nothing. A finding in an npm package is fixed as an audit finding is. One in the base image is fixed by a newer `node:24-alpine`: a release rebuilds the image from the newest one, so merging any change that releases takes it.
- `fuzz` runs `packages/server/test/bodyFuzz.test.ts` with `FUZZ_RUNS=5000`, a hundred times the bodies each pull request sends, from a seed that changes each run (`FUZZ_SEED`). A failure is a server that answered 500, hung, or took a body its schema refuses (502 is allowed: the test lets the server reach no outside service, and that is its answer then); the log names the endpoint, the seed and the body. Repeat it locally with `FUZZ_SEED=<seed> FUZZ_RUNS=5000 pnpm exec vitest run test/bodyFuzz.test.ts -t <endpoint>` in `packages/server`, then fix the handler or the schema.

## Code scanning

`.github/workflows/codeql.yml` runs GitHub's CodeQL on the workflows and on the TypeScript and JavaScript sources, in two jobs side by side, `workflows` and `analyze`. From 22 to 27 December they were one job, one after the other, to leave a runner free; that kept every pull request waiting about 25 seconds more for the sources' findings. Each language keeps its own `init`: given both at once, CodeQL drops the overlay database that lets a pull request analyse only what it changed. A push to `main` takes about 280 seconds for the sources because it analyses all of them and caches that database; pull requests then take about 90. It runs on a pull request that changes a source file, a workflow or the composite actions, on every push to `main` and every Monday morning, so a new CodeQL query reaches code nobody has touched. Nothing is built: both languages are read from the source (`build-mode: none`). `.github/codeql/config.yml` leaves out generated files.

Findings appear on the pull request, as annotations and a `CodeQL` check that fails when the pull request adds an alert (by default a high or critical security alert, or an error), and in the Security tab under Code scanning. Fix a finding, or dismiss it in the Security tab with the reason. Dependabot's actions updates run it too: their token is read-only by default, and the job's `permissions` raises it to `security-events: write` to upload.

The check fails only on alerts a pull request adds, so an alert that a scan of `main` opens (a new query, say) fails nothing and has to be read on purpose. Read open alerts when they appear and fix or dismiss each, so the list stays empty and a new entry means something new. To list them: `gh api "repos/Blazeiscoding/OwnBase/code-scanning/alerts?state=open&per_page=50" --jq '.[] | "\(.number) \(.rule.id) \(.most_recent_instance.location.path):\(.most_recent_instance.location.start_line)"'`. A dismissal comment is cut at 280 characters.

## Release notes

A release's notes open with "What changed": one line for each pull request merged into `main` since the newest release the released commit contains, then a link that compares the two tags, then the artifacts and checksums. The Release workflow's `manifest` job lists them with `scripts/release-changes.mjs` (the merge commits on `main`'s first-parent line, each pull request's title read with `gh`) and `scripts/release-manifest.mjs` writes them into the notes. A pull request's title is what people read there, as it is written, so make it one plain sentence about what changed for someone using OwnBase. If the list cannot be made, the release goes out without it and the run shows a warning.

## When a release repeats the tests

A Release run from `main` used to run the unit and browser tests a second time, eight of its nineteen jobs, minutes after Checks had passed on the same files. The account runs 20 jobs at once, so those jobs made others wait. Now `plan` asks `scripts/release-tested.mjs` first, and the `unit` and `browser` jobs start only when it does not answer `skip`. It answers `skip` when all of this holds:

- exactly one pull request was merged into `main` as this commit, its base branch was never changed, and no other pull request had the same head;
- the newest Checks run of that pull request's last commit succeeded on its latest attempt, and so did every job the run lists. Only `clean-up`, which tests nothing, may be skipped;
- this commit's tree is the tree of the pull request's last commit;
- `main`, as it stood when that Checks run was created, was already part of that last commit.

The last two are how it knows which files Checks tested. Checks tests the merge of `main` and the pull request, and the API does not say which merge commit that was. A run's log or an artifact could say, but the pull request's own workflow writes those. So the script works it out. Merging a `main` that the branch already contains changes nothing, so the merge has the branch's own files. Where `main` was comes from GitHub's log of pushes to it, which nobody can write to, and the commits and trees come from git. ci.yml is one of those files, so the Checks that ran is the one on `main`.

Any other answer, and any error, means the tests run as before; the `plan` job shows the reason as a notice. The usual reason is a branch that was behind `main` when its Checks ran, so bring a branch up to date before its last run. A branch that contains the one merged before it counts too. A version tag and a run by hand always run everything. A pull request that changes the release leaves these tests to the Checks run beside it, so a change to Release's own `unit` and `browser` jobs is first proved by a run by hand. `node scripts/release-tested.mjs <commit>...` prints the answer for commits already on `main`, and changes nothing.

`mac-gate` lets a release go on without `unit` and `browser` only when both are "skipped" and `plan` itself said so. Skipped for any other reason, cancelled or failed, they stop the release. The browser tests ran on the packed server, so the `server` job now also unpacks its archive and starts it, on every release.

Counted on the releases of #669 and #671 (22 December 2026): the eight repeated jobs took 12 of about 30 minutes of runner time. A release that skips them has 12 jobs instead of 19, `mac-gate` and `task-cache` counted, and at most six run at once instead of thirteen. `task-cache` should take one or two minutes when little changed and about six when everything did, which is an estimate from the times of the jobs it replaces.

## A release without its Mac build

GitHub sometimes has no free Mac runner. A job then waits 15 minutes and ends as "cancelled" with no step run, and until 22 December 2026 that stopped the whole release. From 22 to 25 December the `mac` job got an Apple silicon runner on 4 of 16 tries, and GitHub wrote "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times" on each.

So the `mac-intel` job makes the same universal disk image on an Intel Mac (`macos-26-intel`, a separate pool, there within seconds), from the same steps in `.github/actions/mac-package`, beside the `mac` job. Until 27 December it started only once `mac` had given up, which put 15 minutes in front of 6 releases of 11. Whichever build is ready first stops the other: `stop-mac` and `stop-mac-intel` do nothing but enter the other job's concurrency group, which cancels it whether it is still queued or already running. With an Apple silicon runner free that build takes about 3.5 minutes and wins; the Intel one takes 4 to 10. The two upload under names of their own, `release-mac` and `release-mac-intel`, and `mac-gate` says in `from` which one `manifest` and `publish` take. It takes the Intel build only when `stop-mac` ran, which is what tells its ending of the `mac` job from a person's. A run whose other Mac job was stopped shows as "cancelled" in the Actions list though it released. If neither job gets a runner, a release from `main` goes out for Windows, Linux, the server and the image, and the Mac build follows:

- The `mac-gate` job (`scripts/release-mac.mjs gate`) reads the Mac jobs through the API. It lets the release go on without a Mac build only when both had no steps, no runner and GitHub's own message, "The job was not acquired by Runner of type hosted even after multiple attempts". A Mac job, Apple silicon or Intel, that failed, timed out or was cancelled by a person stops the release, and so does an API that does not answer. If GitHub ever changes that message, releases without a Mac stop too, and `NO_RUNNER` in the script needs the new words. A version tag or a run by hand always needs the Mac build.
- The release notes open by saying there is no Mac app and which version to take. `latest.json` still names the newest release, and carries the newest Mac build under `mac` (tag, URL, size, SHA-512). The `manifest` job copies that from the `latest.json` on `dl.ownbase.site`, and stops the release when it cannot read it. Once `updateKey.ts` holds keys it also needs that file's signature, so the first release after signing is turned on needs its Mac build. The website's Mac button and the Mac app's notice use the newest Mac build. The clean-up on R2 never deletes its folder.
- `.github/workflows/release-mac-follow.yml` runs every three hours. While the newest release has no Mac build and no Release run from a push or by hand is queued or running, it reruns the newest Release run from `main` in full. The rerun is published as the next alpha, and only with its Mac build, because `mac-gate` lets a commit out without one only once. It stops after ten attempts of one run (GitHub allows 50 reruns, within 30 days), and leaves a run that a person cancelled alone.

A run that published without its Mac build is expected to show as failed on GitHub, since its Mac job did not finish. Its `publish` job says whether it went out.

## Publishing

`publish` pushes the image to GHCR and copies the files to R2 side by side, in one step with a log of each. They took 30 and 32 seconds one after the other (medians of 43 releases, 20 to 26 December 2026) and need nothing from one another. The order that matters is unchanged: both are done before the provenance is signed and the release is created, and `latest` and `latest.json` move only after that. If either upload fails, nothing is published. The other one still runs to its end, so R2 can then hold a version's files that no release names; the next run for the same tag writes over them.

## Build provenance

The Release workflow's `publish` job signs build provenance (`actions/attest-build-provenance`) for the image it pushed, by the digest it has just checked, and for every file `SHA256SUMS` lists, before it creates the release. It is the only job with `id-token: write` and `attestations: write`. The provenance is kept with the repository's attestations, not pushed to the registry, and `gh attestation verify` checks it. The image itself is still built with BuildKit's own provenance and SBOM off (`.github/actions/container-image`), since those carry timestamps and would change its digest on every build. No SBOM is attached yet: the server is one bundled file, so a scan of the image or the server archive would miss most of the npm packages in it. A failure in either step stops the run before the release is created.

## Signed update feed

The `manifest` job writes `release/feed/latest.json` with `scripts/release-feed.mjs write`: each published file's URL, size and SHA-512, as canonical JSON. It does this on every run, pull requests included. For a release from `main`, the `feed` job signs those bytes into `latest.json.sig` with the secret `UPDATE_SIGNING_KEY` of the `release` environment, which only `main` may use. It is the only job that sees that secret, and it has no R2 keys and no write token. It refuses a signature that no public key in `apps/desktop/src/main/updateKey.ts` accepts. Without the secret it signs nothing and shows a notice. `publish` waits for it and is skipped when it fails. Its last step uploads `latest.json.sig` and then `latest.json`. When there is no signature, it deletes the old `latest.json.sig` first. [Signed updates](DEPLOYMENT.md#signed-updates) explains the keys and the two stages.

## The Atlas workflow

`.github/workflows/atlas.yml` runs after every push to `main`. It builds the project atlas and uploads it to `https://dl.ownbase.site/atlas/index.html` in the R2 bucket the downloads use, with the release's R2 keys, overwriting the copy before. The atlas is 17 MB and changes with any file, so it is not in the repository: until 2026-11-17 a copy was committed after every merge, and those copies are most of the repository's size. `pnpm visualizer:build` makes a local copy at `docs/PROJECT-VISUALIZER.html`, which git ignores. The same run rebuilds the docs site in `apps/docs` (served at `https://docs.ownbase.site` by its own Cloudflare Pages project, `ownbase-docs`) and commits it to `main` when it changed, without `[skip ci]`, so Cloudflare Pages deploys it.

## Soak

`.github/workflows/soak.yml` measures one server under steady use: `scripts/measure-soak.mts` starts a server and scripted people who post, reply, react, upload, join and leave, drop and reconnect, sign in and out and start huddles, and prints the server's memory, event loop delay and send-to-receive time once a minute, then whether any line climbed. It runs only when started by hand, on a standard runner, and uploads nothing: the results are in the log. A run that has a failed action ends red.

Start it with `gh workflow run soak.yml -f minutes=60 -f people=50 -f history=50000`. Its inputs:

- `minutes` (60) and `rate` (1, a multiple of how often everyone acts).
- `people` (20). People come in blocks of 20 (`scripts/soak-cast.mjs`): every full block plays the whole cast again with its own huddle channel, and anyone after the last full block only listens. 18 is the least.
- `history` (20000): messages in the workspace before the run starts. 200 people and 200,000 messages take about two minutes to set up before the timed run.
- `measure`: `soak`, or `snapshot` to run `scripts/measure-snapshot.mts` instead, which times the handshake for a workspace of `members` (2000) people and `channels` (300) public channels, once and for 100 people arriving at once.

The first step prints the runner's CPU and memory; they vary between runs, so quote them with the results. [How many people a server holds](DEPLOYMENT.md#how-many-people-a-server-holds) gives the published runs.

## Repository settings

These are on in the repository's settings rather than in a file, so they are listed here:

- **Dependabot alerts.** GitHub reports a known advisory in the lockfile in the Security tab, beside the audit step in Checks, which fails a pull request on a high or critical one.
- **Secret scanning with push protection.** A push that contains something shaped like a known provider's key is refused. If a test needs a secret, build it from plain words (`"test-secret-" + "a".repeat(8)`); GitGuardian also scans every pull request.
- **Private vulnerability reporting.** Security reports come in through the Security tab's "Report a vulnerability" form, which `SECURITY.md` and the issue forms point to.
- **A rule on `main`** that refuses force-pushes and deleting the branch. Ordinary pushes, such as the Atlas workflow's commit of the docs pages, still go through.

Issue forms live in `.github/ISSUE_TEMPLATE/`: a bug report and a feature request. Blank issues are still allowed, and the chooser links the private security form.
