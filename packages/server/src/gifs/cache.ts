/**
 * What the server keeps of a provider's answers (K21), in memory: forgetting
 * costs one more call to the provider after a restart, which is not worth a
 * write. Entries go after `ttlMs`, and the oldest go first once there are more
 * than `maxEntries` of them or they hold more than `maxBytes`. Two people
 * asking for the same thing at once share one call.
 */
export class GifCache<T> {
  private entries = new Map<string, { value: T; until: number; bytes: number }>();
  private pending = new Map<string, Promise<T>>();
  private bytes = 0;

  constructor(
    private readonly opts: {
      ttlMs: number;
      maxEntries: number;
      maxBytes?: number;
      sizeOf?: (value: T) => number;
    },
  ) {}

  get(key: string, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.until <= now) {
      this.bytes -= entry.bytes;
      return undefined;
    }
    // Back to the end: the most recently used is the last to go.
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, now = Date.now()): void {
    const bytes = this.opts.sizeOf?.(value) ?? 0;
    const max = this.opts.maxBytes ?? Infinity;
    if (bytes > max) return;
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.bytes -= old.bytes;
    }
    this.entries.set(key, { value, until: now + this.opts.ttlMs, bytes });
    this.bytes += bytes;
    for (const [oldest, entry] of this.entries) {
      if (this.entries.size <= this.opts.maxEntries && this.bytes <= max) break;
      this.entries.delete(oldest);
      this.bytes -= entry.bytes;
    }
  }

  /** What is kept for `key`, or what `load` gives, kept; one `load` at a time for each key. */
  async through(key: string, load: () => Promise<T>): Promise<T> {
    const kept = this.get(key);
    if (kept !== undefined) return kept;
    const running = this.pending.get(key);
    if (running) return running;
    const loading = load().then((value) => {
      this.set(key, value);
      return value;
    });
    this.pending.set(key, loading);
    try {
      return await loading;
    } finally {
      this.pending.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.entries.size;
  }
}
