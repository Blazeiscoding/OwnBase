import type { Lifecycle } from "./lifecycle.js";

/** The wait after a round that failed, doubled for each failure in a row up to the most. */
const FAILED_WAIT_MS = 30_000;
const FAILED_WAIT_MOST_MS = 5 * 60_000;

/**
 * One timer set for the soonest of many times something comes due, rather
 * than one per row. Armed again after each round, and whenever the soonest
 * may have changed. A time later than a timer can wait wakes it to wait again.
 * A round that fails leaves the soonest where it was, already past, so the
 * next waits a while rather than starting again at once, hundreds of times a
 * second; a round that succeeds ends the wait.
 */
export class SoonestTimer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  /** No round before this, after one failed. */
  private notBefore = 0;

  constructor(
    private readonly opts: {
      lifecycle: Lifecycle;
      /** When the soonest comes due, or null when nothing waits. */
      next(): number | null;
      /** A round; false when it failed, as `BackgroundWork.maintain` says. */
      due(): boolean | void;
      /** Never armed, such as in an isolated copy. */
      off?: boolean;
    },
  ) {
    opts.lifecycle.onClose(() => this.clear());
  }

  arm(): void {
    this.clear();
    if (this.opts.lifecycle.closing || this.opts.off) return;
    const next = this.opts.next();
    if (next === null) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (this.opts.lifecycle.closing) return;
        if (this.opts.due() === false) {
          this.failures++;
          const wait = FAILED_WAIT_MS * 2 ** (this.failures - 1);
          this.notBefore = Date.now() + Math.min(wait, FAILED_WAIT_MOST_MS);
        } else {
          this.failures = 0;
          this.notBefore = 0;
        }
        this.arm();
      },
      Math.min(Math.max(0, Math.max(next, this.notBefore) - Date.now()), 2_147_483_647),
    );
    this.timer.unref();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
