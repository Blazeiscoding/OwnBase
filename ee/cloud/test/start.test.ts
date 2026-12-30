import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ControlPlane } from "../src/controlPlane.js";

/**
 * Starting workspaces whose server may stop at once, with a stand-in for the
 * server. What the control plane logged says why a wait ended, so nothing
 * here depends on how fast the machine is.
 */
const server = fileURLToPath(new URL("./fixtures/healthServer.mjs", import.meta.url));
const ALWAYS = 1_000;
const PORTS = { from: 22000, to: 22099 };

let dataDir: string;
let plane: ControlPlane;
let logged: string[];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "ownbase-cloud-"));
  logged = [];
  plane = new ControlPlane({
    dataDir,
    domain: "ownbase.test",
    server: { command: process.execPath, args: [server] },
    token: "x".repeat(40),
    ports: PORTS,
    caddy: null,
    log: (message) => logged.push(message),
  });
});

afterEach(async () => {
  await plane.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

const folder = (slug: string) => join(dataDir, "workspaces", slug);
const failStarts = (slug: string, times: number) => {
  mkdirSync(folder(slug), { recursive: true });
  writeFileSync(join(folder(slug), "fail-starts"), String(times));
};
/** Workspaces the control plane knows from before it was started again. */
const known = (...slugs: string[]) => {
  for (const [i, slug] of slugs.entries())
    plane.registry.add({
      slug,
      name: slug,
      ownerEmail: "ada@acme.example",
      plan: "team",
      state: "active",
      port: PORTS.from + i,
      claimCode: "claim-0123456789abcdef",
    });
};
const input = (slug: string) => ({
  slug,
  name: slug,
  ownerEmail: "ada@acme.example",
  plan: "team" as const,
});
const processState = (slug: string) => plane.supervisor.status(slug).state;
const stoppedFirst = (slug: string) =>
  expect.stringMatching(new RegExp(`^${slug} did not start: .* stopped \\(exit 1\\) before it`));

describe("starting the workspaces again", () => {
  it("does not wait for one whose server stops, and keeps trying that one", async () => {
    known("aaa", "bbb", "ccc");
    failStarts("aaa", ALWAYS);
    failStarts("bbb", ALWAYS);
    const starting = plane.start();
    // Its export has started it, and seen it stop, before its turn comes.
    await plane.export("bbb");
    await starting;
    expect(logged).toContainEqual(stoppedFirst("aaa"));
    expect(logged).toContainEqual(stoppedFirst("bbb"));
    expect(processState("ccc")).toBe("running");
    for (const slug of ["aaa", "bbb"])
      await expect
        .poll(() => plane.supervisor.status(slug).restarts, { timeout: 20_000 })
        .toBeGreaterThan(0);
  }, 90_000);

  it("leaves one paused meanwhile paused", async () => {
    known("aaa", "bbb", "ccc");
    await Promise.all([plane.start(), plane.suspend("bbb")]);
    expect(plane.registry.get("bbb")!.state).toBe("suspended");
    expect(processState("bbb")).toBe("stopped");
    expect(processState("ccc")).toBe("running");
  }, 60_000);

  it("leaves one deleted meanwhile deleted, without its folder", async () => {
    known("aaa", "bbb", "ccc", "ddd");
    mkdirSync(join(folder("ddd"), "data"), { recursive: true });
    const [, removed] = await Promise.all([plane.start(), plane.remove("ddd")]);
    expect(plane.registry.get("ddd")!.state).toBe("deleted");
    expect(processState("ddd")).toBe("stopped");
    expect(existsSync(folder("ddd"))).toBe(false);
    expect(existsSync(join(removed.export, "manifest.json"))).toBe(true);
    expect(processState("ccc")).toBe("running");
  }, 60_000);
});

describe("a server that stops once and would run the next time", () => {
  it("is not created or resumed by halves, and either works when asked again", async () => {
    failStarts("acme", 1);
    await expect(plane.create(input("acme"))).rejects.toThrow(/stopped \(exit 1\) before it/);
    expect(plane.registry.get("acme")).toBeNull();
    expect(processState("acme")).toBe("stopped");
    expect(existsSync(folder("acme"))).toBe(false);
    expect((await plane.create(input("acme"))).process.state).toBe("running");

    await plane.suspend("acme");
    failStarts("acme", 1);
    await expect(plane.resume("acme")).rejects.toThrow(/stopped \(exit 1\) before it/);
    expect(plane.registry.get("acme")!.state).toBe("suspended");
    expect(processState("acme")).toBe("stopped");
    expect(await plane.resume("acme")).toMatchObject({
      state: "active",
      process: { state: "running" },
    });
  }, 60_000);

  it("still gives the export its copy, and comes back on its own", async () => {
    await plane.create(input("acme"));
    failStarts("acme", 1);
    const { path } = await plane.export("acme");
    expect(existsSync(join(path, "manifest.json"))).toBe(true);
    expect(plane.registry.get("acme")!.state).toBe("active");
    expect(logged).toContainEqual(expect.stringMatching(/^acme did not start again after its/));
    await expect
      .poll(() => plane.supervisor.status("acme"), { timeout: 20_000 })
      .toMatchObject({ state: "running", restarts: 1 });
  }, 60_000);
});
