import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { parseArgs } from "node:util";
import type { ServerToClient } from "@ownbase/protocol";
import { parseArgsOptions } from "../src/cli/flags.js";
import { parseStartOptions } from "../src/cli/startOptions.js";
import {
  RELEASE_FEED,
  RELEASE_NOTICE_ID,
  releaseNotice,
  releaseTag,
  startReleaseCheck,
  type ReleaseCheckOptions,
} from "../src/releaseCheck.js";
import type { WorkspaceServer } from "../src/server.js";
import * as harness from "./harness.js";
import { closeSockets, startServer } from "./harness.js";

/**
 * The server's daily look for a newer release (item 33): it reads the tag in
 * dl.ownbase.site's latest.json, tells only the owner and admins, can be
 * turned off, never runs in a build from source, and says once in the log
 * when the feed cannot be read.
 */
let server: WorkspaceServer | undefined;
let base: string;
const sockets: WebSocket[] = [];
afterEach(async () => {
  closeSockets(sockets);
  await server?.stop();
  server = undefined;
});

/** A feed that answers `tag`, counting what was asked and how. */
function feed(tag: unknown = "v0.2.0-alpha.190") {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    asked.push({ url, init });
    return Response.json({ tag, files: {} });
  });
  return { fetch, asked };
}

const quietLog = () => ({ info: vi.fn() });

describe("which release the feed names", () => {
  it("is its tag, when that is a version", () => {
    expect(releaseTag({ tag: "v0.2.0-alpha.186", files: {} })).toBe("v0.2.0-alpha.186");
    expect(releaseTag({ tag: "nightly" })).toBeNull();
    expect(releaseTag({ tag: "v0.2.0-alpha.186/../../x" })).toBeNull();
    expect(releaseTag(null)).toBeNull();
  });

  it("is a notice only when newer than this server, with its release notes", () => {
    expect(releaseNotice("0.2.0-alpha.186", "v0.2.0-alpha.190")).toEqual({
      id: RELEASE_NOTICE_ID,
      tone: "status",
      text: "OwnBase 0.2.0-alpha.190 is out. This server runs 0.2.0-alpha.186.",
      link: {
        label: "Release notes",
        url: "https://github.com/Blazeiscoding/OwnBase/releases/tag/v0.2.0-alpha.190",
      },
    });
    expect(releaseNotice("0.2.0-alpha.186", "v0.2.0-alpha.186")).toBeNull();
    expect(releaseNotice("0.2.0-alpha.186", "v0.2.0-alpha.99")).toBeNull();
    expect(releaseNotice("0.2.0-alpha.186", null)).toBeNull();
  });
});

describe("the daily look", () => {
  it("asks latest.json and sends nothing about the workspace", async () => {
    const { fetch, asked } = feed();
    const check = startReleaseCheck("0.2.0-alpha.186", quietLog(), {
      fetch,
      firstAfterMs: 60_000,
    });
    try {
      await check.check();
      expect(asked).toHaveLength(1);
      expect(asked[0]!.url).toBe(RELEASE_FEED);
      expect(asked[0]!.init.headers).toEqual({ accept: "application/json" });
      expect(asked[0]!.init.method).toBeUndefined();
      expect(asked[0]!.init.body).toBeUndefined();
      expect(check.notice()?.text).toContain("0.2.0-alpha.190");
    } finally {
      check.stop();
    }
  });

  it("looks again a day later", async () => {
    vi.useFakeTimers();
    try {
      const { fetch } = feed();
      const check = startReleaseCheck("0.2.0-alpha.186", quietLog(), { fetch });
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(23 * 60 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(2);
      check.stop();
      await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60_000);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says once in the log that it could not look, and keeps what it last heard", async () => {
    const log = quietLog();
    let offline = false;
    const fetch = vi.fn(async () => {
      if (offline) throw new TypeError("fetch failed");
      return Response.json({ tag: "v0.2.0-alpha.190" });
    });
    const check = startReleaseCheck("0.2.0-alpha.186", log, { fetch, firstAfterMs: 60_000 });
    try {
      await check.check();
      offline = true;
      await check.check();
      await check.check();
      expect(log.info).toHaveBeenCalledTimes(1);
      expect(log.info.mock.calls[0]![0]).toBe(
        `Could not look for a newer OwnBase release at ${RELEASE_FEED} (fetch failed).`,
      );
      expect(check.notice()?.id).toBe(RELEASE_NOTICE_ID);
    } finally {
      check.stop();
    }
  });
});

describe("the notice in the app", () => {
  async function workspace(releaseCheck: ReleaseCheckOptions | false) {
    ({ server, base } = await startServer({ dataDir: ":memory:", releaseCheck }));
    const owner = await harness.register(base, "owner");
    const admin = await harness.register(base, "admin");
    const member = await harness.register(base, "member");
    await harness.request(base, `/api/admin/users/${admin.id}`, {
      method: "PATCH",
      token: owner.token,
      body: { role: "admin" },
    });
    return { owner, admin, member };
  }

  const noticesFor = async (token: string) => {
    const ready = (await harness.connect(base, token, sockets)).find(
      (frame) => frame.type === "ready",
    ) as Extract<ServerToClient, { type: "ready" }>;
    return ready.notices ?? [];
  };

  /** Until the server has looked, which it does as soon as it starts here. */
  const looked = (fetch: ReturnType<typeof vi.fn>) =>
    vi.waitFor(() => expect(fetch).toHaveBeenCalled());

  it("shows the owner and admins a newer release, and nobody else", async () => {
    const { fetch } = feed();
    const { owner, admin, member } = await workspace({
      running: "0.2.0-alpha.186",
      fetch,
      firstAfterMs: 0,
    });
    await looked(fetch);
    const ids = async (token: string) => (await noticesFor(token)).map((notice) => notice.id);
    await vi.waitFor(async () => expect(await ids(owner.token)).toEqual([RELEASE_NOTICE_ID]));
    expect(await ids(admin.token)).toEqual([RELEASE_NOTICE_ID]);
    expect(await ids(member.token)).toEqual([]);
  });

  it("says nothing while the server runs the newest release", async () => {
    const { fetch } = feed("v0.2.0-alpha.186");
    const { owner } = await workspace({ running: "0.2.0-alpha.186", fetch, firstAfterMs: 0 });
    await looked(fetch);
    expect(await noticesFor(owner.token)).toEqual([]);
  });

  it("asks nothing when turned off", async () => {
    const { owner } = await workspace(false);
    expect(await noticesFor(owner.token)).toEqual([]);
  });

  it("asks nothing from a build the Release workflow did not make, as in every test", async () => {
    // Without `running`, the version is the build's, and a build from source has none.
    const { fetch } = feed();
    const { owner } = await workspace({ fetch, firstAfterMs: 0 });
    // oxlint-disable-next-line ownbase/no-real-sleep -- nothing being asked is what this waits for.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetch).not.toHaveBeenCalled();
    expect(await noticesFor(owner.token)).toEqual([]);
  });
});

describe("the switch", () => {
  const start = (args: string[], env: Record<string, string> = {}) =>
    parseStartOptions(
      parseArgs({ args, options: parseArgsOptions(), allowPositionals: true }).values,
      {
        env: (name) => env[name],
        readFile: () => "",
        exists: () => false,
        script: "/opt/ownbase/ownbase-server.js",
      },
    );

  it("is off with --no-release-check or OWNBASE_RELEASE_CHECK=off, and left to the build otherwise", () => {
    expect(start(["--no-release-check"]).releaseCheck).toBe(false);
    expect(start([], { RELEASE_CHECK: "off" }).releaseCheck).toBe(false);
    expect(start([]).releaseCheck).toBeUndefined();
    expect(start([], { RELEASE_CHECK: "on" }).releaseCheck).toBeUndefined();
  });
});
