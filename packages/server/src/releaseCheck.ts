import { isOffered, type ServerNotice } from "@ownbase/protocol";
import type { FastifyBaseLogger } from "fastify";
import type { ServerContext } from "./core/context.js";
import { SERVER_RELEASE } from "./version.js";

/**
 * Where the newest release is named: the file the Release workflow writes
 * last, once every file of a release is on dl.ownbase.site, and the one the
 * desktop app and the website read too.
 */
export const RELEASE_FEED = "https://dl.ownbase.site/latest.json";
const RELEASES = "https://github.com/Blazeiscoding/OwnBase/releases/tag/";
const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const RELEASE_CHECK_EVERY_MS = 24 * 60 * 60_000;
/** A minute after the start, so a server that starts and stops at once asks nothing. */
const FIRST_AFTER_MS = 60_000;
const TIMEOUT_MS = 15_000;
/**
 * One id for every newer release: Not now puts the notice away for two
 * weeks however many alphas come out meanwhile, as they do most days.
 */
export const RELEASE_NOTICE_ID = "release:newer";

/** What a test gives in place of the network and the build. */
export interface ReleaseCheckOptions {
  /** The version this server is, as a release names it without its v. */
  running?: string;
  /** Answers in place of `fetch`. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  firstAfterMs?: number;
  everyMs?: number;
}

/** The newest release's tag in a latest.json, or null when it names none. */
export function releaseTag(body: unknown): string | null {
  const tag = (body as { tag?: unknown } | null)?.tag;
  return typeof tag === "string" && TAG.test(tag) ? tag : null;
}

/** The notice for a newer release than `running`, or null when there is none. */
export function releaseNotice(running: string, tag: string | null): ServerNotice | null {
  if (!tag || !isOffered(tag, running)) return null;
  return {
    id: RELEASE_NOTICE_ID,
    tone: "status",
    text: `OwnBase ${tag.slice(1)} is out. This server runs ${running}.`,
    link: { label: "Release notes", url: `${RELEASES}${tag}` },
  };
}

export interface ReleaseCheck {
  /** For the owner and admins, as of the last answer. */
  notice(): ServerNotice | null;
  /** Looks now, as the daily timer does. Never throws. */
  check(): Promise<void>;
  stop(): void;
}

/**
 * Asks for latest.json a minute after the start and then once a day. The
 * request carries nothing but itself: no workspace, account, version or
 * address of the server's own, so the host serving the feed learns the
 * address the request came from and no more. The feed is not trusted for
 * anything but a version to name: a notice links only to that version's
 * release notes on GitHub, and nothing is downloaded or installed. When the
 * feed cannot be read, it says so once in the log and tries again the next
 * day, keeping what it last heard.
 */
export function startReleaseCheck(
  running: string,
  log: Pick<FastifyBaseLogger, "info">,
  options: ReleaseCheckOptions & { signal?: AbortSignal } = {},
): ReleaseCheck {
  const fetcher = options.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let tag: string | null = null;
  let failing = false;
  let stopped = false;

  const check = async () => {
    try {
      const response = await fetcher(RELEASE_FEED, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(TIMEOUT_MS)])
          : AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`it answered ${response.status}`);
      const named = releaseTag(await response.json());
      if (!named) throw new Error("it names no release");
      tag = named;
      failing = false;
    } catch (err) {
      if (stopped || failing) return;
      failing = true;
      const why = err instanceof Error ? err.message : String(err);
      log.info(`Could not look for a newer OwnBase release at ${RELEASE_FEED} (${why}).`);
    }
  };

  let timer: NodeJS.Timeout = setTimeout(function look() {
    void check().finally(() => {
      if (stopped) return;
      timer = setTimeout(look, options.everyMs ?? RELEASE_CHECK_EVERY_MS);
      timer.unref();
    });
  }, options.firstAfterMs ?? FIRST_AFTER_MS);
  timer.unref();

  return {
    notice: () => releaseNotice(running, tag),
    check,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * The server's daily look for a newer release, started once it listens and
 * stopped with it, and the notice it gives the owner and admins. Nothing is
 * asked for when `releaseCheck` is false, by a build from source, by an
 * isolated copy, or while the server is part of the desktop app, which
 * updates itself and says so (its hosting turns this off).
 */
export function registerReleaseCheck(ctx: ServerContext): () => ServerNotice | null {
  const { opts, lifecycle, log } = ctx;
  const given = typeof opts.releaseCheck === "object" ? opts.releaseCheck : {};
  const running = given.running ?? SERVER_RELEASE;
  if (opts.releaseCheck === false || opts.isolated || !running) return () => null;
  let releases: ReleaseCheck | null = null;
  lifecycle.onStart(() => {
    releases = startReleaseCheck(running, log, { ...given, signal: lifecycle.signal });
  });
  lifecycle.onClose(() => releases?.stop());
  return () => releases?.notice() ?? null;
}
