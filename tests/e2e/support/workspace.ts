import { test, expect } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort, stopServer, untilHealthy } from "./server.js";

/** The address of the scenario's own workspace, set before each scenario. */
export let base = "";
/** The claim code its server printed, for a scenario tagged `@unowned`. */
export let claimCode = "";
let server: ChildProcess | undefined;
let data = "";

/**
 * Every scenario has a workspace of its own: the built server on a free port
 * with fresh data, so each runs the same alone, in any order, and after
 * another failed, rather than building on the accounts and state an earlier
 * scenario left (REV-08). Alice, who owns it, and Bobby are registered before
 * a scenario starts, as if they had signed up; a scenario tagged `@unowned`
 * starts with nobody, to see the workspace before anyone claims it.
 *
 * Each spec file calls this once at its top. The hooks are registered by the
 * call rather than when this module loads: one worker runs every file, and
 * loads this module only once.
 */
export function eachScenarioHasAWorkspace() {
  test.beforeEach(async ({}, testInfo) => {
    data = mkdtempSync(join(tmpdir(), "ownbase-e2e-"));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    claimCode = "";
    server = spawn(
      process.execPath,
      [
        "apps/server-cli/dist/ownbase-server.js",
        "--data",
        data,
        "--port",
        String(port),
        "--host",
        "127.0.0.1",
        "--no-mdns",
        "--name",
        "Product Test",
        "--allow-private-hooks",
        // These scenarios seed history by posting hundreds of messages in a
        // loop, which is the bulk import the limits are meant to refuse. What
        // is under test here is the browser, and rationing has its own suite.
        "--no-rate-limits",
      ],
      { windowsHide: true, stdio: "pipe" },
    );
    let startupOutput = "";
    server.stdout!.on("data", (chunk) => {
      startupOutput += String(chunk);
      claimCode = startupOutput.match(/Claim code: (\S+)/)?.[1] ?? "";
    });
    await untilHealthy(base);
    if (testInfo.tags.includes("@unowned")) return;
    // From this machine and with no browser's Origin, so no claim code is
    // asked for; the first to register owns the workspace.
    for (const handle of ["alice", "bobby"]) {
      const registered = await fetch(`${base}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle, displayName: handle, password: "password123" }),
      });
      expect(registered.status, `registering ${handle}`).toBe(201);
    }
  });
  test.afterEach(async () => {
    await stopServer(server);
    server = undefined;
    if (data) rmSync(data, { recursive: true, force: true });
  });
}
