import type { Lifecycle } from "./lifecycle.js";

/** The wait after a round that failed, doubled for each failure in a row up to the most. */
const FAILED_WAIT_MS = 30_000;
const FAILED_WAIT_MOST_MS = 5 * 60_000;
/** The longest one wait lasts before the wall clock is read again. */
const LOOK_AGAIN_MS = 60_000;

/**
 * One timer set for the soonest of many times something comes due, rather
 * than one per row. Armed again after each round, and whenever the soonest
 * may have changed. It looks at the wall clock at least once a minute, so a
 * computer that slept still runs what came due while it slept within a minute.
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
    this.wait(Math.max(next, this.notBefore));
  }

  /**
   * Waits for `at` by the wall clock, looking again at least every
   * `LOOK_AGAIN_MS`: a timer's own clock stops while the computer sleeps, so
   * one wait for the whole time would wake late by however long it slept.
   */
  private wait(at: number): void {
    this.timer = setTimeout(
      () => {
        this.timer = null;
        if (this.opts.lifecycle.closing) return;
        if (Date.now() < at) this.wait(at);
        else this.round();
      },
      Math.min(Math.max(0, at - Date.now()), LOOK_AGAIN_MS),
    );
    this.timer.unref();
  }

  private round(): void {
    if (this.opts.due() === false) {
      this.failures++;
      const wait = FAILED_WAIT_MS * 2 ** (this.failures - 1);
      this.notBefore = Date.now() + Math.min(wait, FAILED_WAIT_MOST_MS);
    } else {
      this.failures = 0;
      this.notBefore = 0;
    }
    this.arm();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
