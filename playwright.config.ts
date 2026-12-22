import { defineConfig } from "@playwright/test";

// Workspaces these tests start, as child processes or inside the packaged
// app, inherit this: they sign in many times, and the real password cost
// takes about a fifth of a second and 64 MiB each.
process.env.OWNBASE_PASSWORD_COST ??= "ln=4,r=8,p=1";

export default defineConfig({
  // The scenarios, one file per area; their helpers are in tests/e2e/support.
  testDir: "./tests/e2e/web",
  // What the tests launch must be built from the checkout (IMP-08).
  globalSetup: "./tests/e2e/fresh-web.setup.ts",
  outputDir: "test-results/web",
  // Every scenario starts a workspace of its own (REV-08), so they can run in
  // any order. That lets CI split them into shards that run side by side
  // (`--shard`) by scenario rather than by file.
  //
  // CI runs the Chromium scenarios in three shards (ten, nine and nine),
  // taken in order: the files by name, then each file's scenarios as written.
  // The order spreads the slow ones so the shards take about the same time:
  // the calls and drafts fill most of the first, the capped timeline (about
  // 30 s) sits in the second, sign-in fills the last. Adding or removing a
  // scenario shifts the boundaries; the CI log prints each scenario's time.
  fullyParallel: true,
  workers: 1,
  // On CI a stray `test.only` fails the run instead of quietly skipping the
  // rest of the suite.
  forbidOnly: !!process.env.CI,
  // One line per test with how long it took, on CI too (where the default
  // prints only dots), so the shards can be balanced from real times.
  reporter: "list",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    actionTimeout: 12_000,
    headless: true,
    viewport: { width: 1280, height: 820 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        // Only Chromium knows these: a fake camera and a microphone playing a
        // tone, granted without asking.
        permissions: ["microphone", "camera"],
        launchOptions: {
          args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        },
      },
    },
    // On an iPhone every browser is WebKit, and Firefox is the other engine
    // people use. Each runs the scenarios tagged @smoke, the main paths.
    // Playwright's WebKit is the engine, not Safari on iOS: it says nothing
    // about the on-screen keyboard or Add to Home Screen.
    { name: "webkit", grep: /@smoke/, use: { browserName: "webkit" } },
    {
      name: "firefox",
      grep: /@smoke/,
      use: {
        browserName: "firefox",
        launchOptions: {
          // Firefox's own fake devices, a test pattern and a tone, given to
          // the page without the prompt.
          firefoxUserPrefs: {
            "media.navigator.streams.fake": true,
            "media.navigator.permission.disabled": true,
          },
        },
      },
    },
  ],
});
