/** How long one proof of who someone is lasts. Counted from the proof, not from what it is used for. */
export const CONFIRMED_FOR_MS = 10 * 60_000;

/**
 * Which sessions belong to someone who has lately shown who they are: by
 * signing in, which every new session comes from, or by giving their password
 * again. The router asks it before a change that a stolen session must not be
 * able to make (`confirm` on the endpoint).
 *
 * By the session's hash, in memory: a restart asks again. A session that has
 * ended needs no removing here. The router signs the caller in first, which
 * an ended session cannot do, and no later session has its hash.
 */
export class Confirmations {
  /** When each proof runs out. In the order given, and each lasts as long, so the oldest is first. */
  private readonly until = new Map<string, number>();

  confirm(sessionHash: string, now = Date.now()): void {
    for (const [hash, until] of this.until) {
      if (until > now) break;
      this.until.delete(hash);
    }
    this.until.delete(sessionHash);
    this.until.set(sessionHash, now + CONFIRMED_FOR_MS);
  }

  holds(sessionHash: string, now = Date.now()): boolean {
    return (this.until.get(sessionHash) ?? 0) > now;
  }

  drop(sessionHash: string): void {
    this.until.delete(sessionHash);
  }
}
