import { describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "@ownbase/protocol/desktop";
import {
  CHECK_EVERY_MS,
  DAY_MS,
  HOUR_MS,
  IN_CALL,
  UPDATES_KEY,
  Updates,
  checkDue,
  compareVersions,
  isOffered,
  offerDue,
  restartAnswer,
  systemUpdates,
  type UpdateDeps,
} from "../src/main/updates.js";

const due = (over: Partial<Parameters<typeof checkDue>[0]> = {}) =>
  checkDue({
    mode: "install",
    automatic: true,
    asked: false,
    checkedAt: null,
    ready: false,
    now: 10 * DAY_MS,
    ...over,
  });

describe("systemUpdates", () => {
  it("installs on Windows and from an AppImage, and only says so on a Mac or from a .deb", () => {
    expect(systemUpdates("win32", {})).toEqual({ mode: "install", feed: "nsis" });
    expect(systemUpdates("linux", { APPIMAGE: "/home/sam/Apps/OwnBase.AppImage" })).toEqual({
      mode: "install",
      feed: "appImage",
    });
    expect(systemUpdates("darwin", {})).toEqual({ mode: "notify", feed: null });
    // Installed from the .deb, which only the system's package tools may replace.
    expect(systemUpdates("linux", {})).toEqual({ mode: "notify", feed: null });
    expect(systemUpdates("linux", { APPIMAGE: "" })).toEqual({ mode: "notify", feed: null });
    expect(systemUpdates("freebsd", {})).toEqual({ mode: "none", feed: null });
  });
});

describe("checkDue", () => {
  it("never looks in a build the Release workflow did not make", () => {
    expect(due({ mode: "none" })).toBe(false);
    expect(due({ mode: "none", asked: true })).toBe(false);
  });

  it("looks at start, then every four hours", () => {
    const now = 10 * DAY_MS;
    expect(due({ checkedAt: null })).toBe(true);
    expect(due({ checkedAt: now - CHECK_EVERY_MS + 1 })).toBe(false);
    expect(due({ checkedAt: now - CHECK_EVERY_MS })).toBe(true);
    expect(CHECK_EVERY_MS).toBe(4 * HOUR_MS);
  });

  it("does not look with the setting off, unless the person asks", () => {
    expect(due({ automatic: false })).toBe(false);
    expect(due({ automatic: false, asked: true })).toBe(true);
  });
});

describe("offerDue", () => {
  const now = 10 * DAY_MS;
  it("offers a version the first time it is ready", () => {
    expect(offerDue({ newVersion: "0.1.0-beta.34", lastOffer: null, now })).toBe(true);
    expect(offerDue({ newVersion: null, lastOffer: null, now })).toBe(false);
  });

  it("brings a version put off back the next day", () => {
    const lastOffer = { version: "0.1.0-beta.34", at: now - HOUR_MS, putOff: true };
    expect(offerDue({ newVersion: "0.1.0-beta.34", lastOffer, now })).toBe(false);
    expect(offerDue({ newVersion: "0.1.0-beta.34", lastOffer, now: now + DAY_MS })).toBe(true);
  });
});

describe("restartAnswer", () => {
  it("refuses during a call, saying why", () => {
    const answer = restartAnswer({ inCall: true, hosting: { running: true } });
    expect(answer).toEqual({ kind: "refuse", reason: IN_CALL });
  });

  it("asks first while hosting, naming the workspace", () => {
    const answer = restartAnswer({
      inCall: false,
      hosting: { running: true, workspaceName: "Acme", startsOnLaunch: true },
    });
    expect(answer.kind).toBe("ask");
    if (answer.kind !== "ask") return;
    expect(answer.question.title).toContain("Acme");
    expect(answer.question.detail).toContain("for a moment");
    const notAgain = restartAnswer({
      inCall: false,
      hosting: { running: true, workspaceName: "Acme", startsOnLaunch: false },
    });
    expect(notAgain.kind === "ask" && notAgain.question.detail).toContain("start hosting it again");
  });
});

describe("versions", () => {
  it("orders pre-releases by number, and before the release", () => {
    expect(compareVersions("0.1.0-beta.2", "0.1.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("0.1.0-beta.10", "0.1.0")).toBeLessThan(0);
    expect(compareVersions("0.2.0", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("v0.1.0-beta.3", "0.1.0-beta.3")).toBe(0);
    expect(compareVersions("not one", "0.1.0")).toBeNull();
  });

  it("offers only a newer version", () => {
    expect(isOffered("0.1.0-beta.10", "0.1.0-beta.8")).toBe(true);
    expect(isOffered("0.1.0-beta.10", "0.1.0-beta.10")).toBe(false);
    expect(isOffered("0.1.0-beta.9", "0.1.0-beta.10")).toBe(false);
    expect(isOffered("nightly", "0.1.0-beta.8")).toBe(false);
  });

  it("offers a pre-release only to a copy that is one", () => {
    expect(isOffered("0.1.1", "0.1.0")).toBe(true);
    expect(isOffered("0.2.0-beta.1", "0.1.0")).toBe(false);
    expect(isOffered("0.2.0-beta.1", "0.1.0-beta.5")).toBe(true);
  });

  it("offers the 0.2.0 alphas to a 0.1.0 beta", () => {
    expect(isOffered("0.2.0-alpha.1", "0.1.0-beta.39")).toBe(true);
  });
});

/** A controller over fakes: settings in memory, a clock that only moves when told. */
function setUp(over: Partial<UpdateDeps> = {}, kept?: unknown) {
  let now = 10 * DAY_MS;
  const stored = new Map<string, unknown>(kept === undefined ? [] : [[UPDATES_KEY, kept]]);
  const statuses: UpdateStatus[] = [];
  const feed = {
    check: vi.fn(async (): Promise<string | null> => "0.1.0-beta.34"),
    download: vi.fn(async (progress: (percent: number) => void) => {
      progress(50);
    }),
    installOnQuit: vi.fn(),
  };
  const deps: UpdateDeps = {
    mode: "install",
    version: "0.1.0-beta.33",
    now: () => now,
    settings: {
      get: async (key) => stored.get(key),
      set: async (key, value) => void stored.set(key, value),
    },
    feed,
    hosting: () => ({ running: false }),
    install: vi.fn(),
    onChange: (status) => statuses.push(status),
    ...over,
  };
  const updates = new Updates(deps);
  return {
    updates,
    feed,
    deps,
    stored,
    statuses,
    advance: (ms: number) => void (now += ms),
  };
}

describe("Updates", () => {
  it("downloads a new version in the background and offers it", async () => {
    const { updates, feed, statuses } = setUp();
    await updates.load();
    await updates.tick();
    expect(feed.download).toHaveBeenCalledTimes(1);
    expect(statuses.some((s) => s.phase === "downloading" && s.progress === 50)).toBe(true);
    expect(updates.status()).toMatchObject({
      phase: "ready",
      newVersion: "0.1.0-beta.34",
      offer: true,
    });
  });

  it("hands the window the question before disconnecting a hosted workspace", async () => {
    const { updates, deps } = setUp({
      hosting: () => ({ running: true, workspaceName: "Acme" }),
    });
    await updates.load();
    await updates.tick();
    const answer = await updates.restart();
    expect(answer).toMatchObject({ restarting: false, question: { button: "Restart to update" } });
    expect(!answer.restarting && answer.question?.title).toContain("Acme");
    expect(deps.install).not.toHaveBeenCalled();
    // Answered yes in the window's dialog, it restarts.
    expect(await updates.restart(true)).toEqual({ restarting: true });
    expect(deps.install).toHaveBeenCalledTimes(1);
  });

  it("does not restart into a call that started while it asked", async () => {
    const { updates, deps } = setUp({ hosting: () => ({ running: true }) });
    await updates.load();
    await updates.tick();
    expect((await updates.restart()).restarting).toBe(false);
    updates.reportCall(true);
    expect(await updates.restart(true)).toEqual({ restarting: false, reason: IN_CALL });
    expect(deps.install).not.toHaveBeenCalled();
  });

  it("says when it could not look, and waits before looking again", async () => {
    const { updates, feed } = setUp({ log: () => {} });
    feed.check.mockRejectedValue(new Error("offline"));
    await updates.load();
    await updates.tick();
    expect(updates.status()).toMatchObject({ phase: "failed" });
    expect(updates.status().error).toMatch(/tries again/);
    await updates.tick();
    expect(feed.check).toHaveBeenCalledTimes(1);
  });
});
