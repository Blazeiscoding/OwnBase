import { getFromUrl, OutboundError, type OutboundOptions } from "../outbound.js";

/** How often one file is asked for before it is given up. */
const TRIES = 6;
/**
 * How long to wait before each further try, when Slack does not say. Its file
 * server refuses without a Retry-After; these together outlast a limit
 * counted by the minute.
 */
const WAITS_MS = [4_000, 8_000, 16_000, 32_000, 64_000];
/** The longest single wait, whatever Retry-After says. */
const LONGEST_WAIT_MS = 120_000;
/**
 * Time trying again may take before files get one try each, and how much of
 * it each file that arrives gives back. So trying again adds at most half an
 * hour to an import, and five seconds for each file it brings.
 */
const SPARE_MS = 30 * 60_000;
const EARNED_MS = 5_000;

/** A file Slack would not give, such as one behind an expired link. */
export class FileUnavailable extends Error {
  constructor(
    message: string,
    /** Whether the same link may work a little later. */
    readonly passing = false,
    /** How long Slack asked us to wait, when it did. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

/** Retry-After, as seconds or a date, in milliseconds from now; null when it asks for no wait. */
function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return ms > 0 ? ms : null;
}

/**
 * Fetches a file once, through the link the export holds. Slack puts a token
 * on the link (`?t=xoxe-…`), so it needs no other sign-in; the link stops
 * working when the file, its channel or the workspace is deleted. Through the
 * outbound guard, so an export cannot point the server at its own network.
 */
export async function fetchFromSlack(
  url: string,
  maxBytes: number,
  guard: Pick<OutboundOptions, "blocked"> = {},
): Promise<Buffer> {
  const page = await getFromUrl(url, {
    accept: "*/*",
    timeoutMs: 120_000,
    ...guard,
    maxBytes,
    maxRedirects: 5,
  });
  if (page.status !== 200)
    throw new FileUnavailable(
      `Slack answered ${page.status}`,
      page.status === 429 || page.status >= 500,
      retryAfterMs(page.retryAfter),
    );
  return page.body;
}

/** Whether asking again may bring the file: not for a dead link, a refused address or a file too large. */
const mayPass = (err: unknown): err is FileUnavailable | OutboundError =>
  err instanceof FileUnavailable
    ? err.passing
    : err instanceof OutboundError &&
      !err.lasting &&
      (err.code === "timeout" || err.code === "unreachable");

/**
 * Fetches an import's files, one at a time, and asks again for one that Slack
 * refuses for now or whose connection drops. Every try is a whole new fetch,
 * so it goes through the same checks as the first.
 *
 * Once a file has used up its tries, the ones after it get a single try until
 * one arrives, so an import with the network down does not wait for each.
 */
export class SlackDownloads {
  private spareMs = SPARE_MS;
  private oneTry = false;

  constructor(
    private readonly fetchFile: (url: string, maxBytes: number) => Promise<Buffer>,
    private readonly wait: (ms: number) => Promise<unknown>,
    private readonly log: (line: string) => void,
  ) {}

  async get(url: string, maxBytes: number, name: string): Promise<Buffer> {
    for (let attempt = 1; ; attempt++) {
      const started = performance.now();
      try {
        const bytes = await this.fetchFile(url, maxBytes);
        this.oneTry = false;
        this.spareMs = Math.min(SPARE_MS, this.spareMs + EARNED_MS);
        return bytes;
      } catch (err) {
        if (attempt > 1) this.spareMs -= performance.now() - started;
        if (this.oneTry || !mayPass(err)) throw err;
        const asked = err instanceof FileUnavailable ? err.retryAfterMs : null;
        const waitMs = Math.min(asked ?? WAITS_MS[attempt - 1] ?? 0, LONGEST_WAIT_MS);
        if (attempt === TRIES || waitMs > this.spareMs) {
          this.oneTry = true;
          this.log(
            `  Gave up on ${name} after ${attempt} ${attempt === 1 ? "try" : "tries"} (${err.message}). The next files get one try each until one arrives.`,
          );
          throw err;
        }
        this.spareMs -= waitMs;
        this.log(
          `  Waiting ${Math.ceil(waitMs / 1000)} s to ask Slack for ${name} again, try ${attempt + 1} of ${TRIES} (${err.message})`,
        );
        await this.wait(waitMs);
      }
    }
  }
}
