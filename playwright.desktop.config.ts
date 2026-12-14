import { defineConfig } from "@playwright/test";

// Workspaces these tests start, as child processes or inside the packaged
// app, inherit this: they sign in many times, and the real password cost
// takes about a fifth of a second and 64 MiB each.
process.env.OWNBASE_PASSWORD_COST ??= "ln=4,r=8,p=1";

export default defineConfig({
  testDir: "./tests/e2e",
  // What the tests launch must be built from the checkout (IMP-08).
  globalSetup: "./tests/e2e/fresh-desktop.setup.ts",
  testMatch: "desktop.spec.ts",
  // Each scenario launches the packaged app on a data folder of its own, so
  // CI can split the one file into shards that run side by side.
  fullyParallel: true,
  workers: 1,
  // On CI a stray `test.only` fails the run instead of quietly skipping the
  // rest of the suite.
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  outputDir: "test-results/desktop",
  expect: { timeout: 15_000 },
});
