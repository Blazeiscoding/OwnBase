import { defaultExclude, defineConfig } from "vitest/config";

// A time limit is there to catch a test that hangs, not one that is slow: on
// a busy machine the five-second default failed tests that pass in one. Each
// project sets it, since a project inside this file takes nothing from the root.
// Each test file runs in a fresh context of a worker that stays up, rather than
// in a worker started for it: the same isolation between files, at about a
// third of the CPU (docs/CI.md, "Unit test pool").
const projectDefaults = { testTimeout: 30_000, hookTimeout: 30_000, pool: "vmForks" as const };

export default defineConfig({
  // As the browser client's build stamps it (src/lib/surface.ts).
  define: { __OWNBASE_SURFACE__: JSON.stringify("web") },
  test: {
    projects: [
      {
        test: {
          name: "helpers",
          environment: "node",
          exclude: [...defaultExclude, "**/*.dom.test.{ts,tsx}"],
          ...projectDefaults,
        },
      },
      {
        test: {
          name: "components",
          include: ["test/**/*.dom.test.{ts,tsx}"],
          environment: "jsdom",
          setupFiles: ["./test/setup.ts"],
          ...projectDefaults,
        },
      },
    ],
  },
});
