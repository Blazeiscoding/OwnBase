import type { ID } from "@ownbase/protocol";
import { SESSION_TTL_MS } from "../auth.js";

/**
 * The sign-in each person last joined each conversation's huddle from. A
 * device whose connection dropped asks to go on with the call when it
 * returns, however long that takes, and cannot know that the person has been
 * in the call on another device since, and may have left there. Letting it in
 * would turn its microphone on for people the person has said goodbye to.
 *
 * Kept past the call's end, which is when it matters, and replaced as the
 * person joins again. A sign-in ends after `SESSION_TTL_MS` without use, so by
 * then no earlier device can come back, and the next join of anyone's clears
 * the entry away. After a restart nothing is known and a device may go on.
 */
export class LastDevices {
  /** Oldest first: joining again moves an entry to the end. */
  private entries = new Map<string, { session: string; at: number }>();

  constructor(private now: () => number = Date.now) {}

  get size(): number {
    return this.entries.size;
  }

  /** `session` is let into this huddle. */
  joined(channelId: ID, userId: ID, session: string): void {
    const now = this.now();
    for (const [key, { at }] of this.entries) {
      if (now - at < SESSION_TTL_MS) break;
      this.entries.delete(key);
    }
    const key = `${channelId} ${userId}`;
    this.entries.delete(key);
    this.entries.set(key, { session, at: now });
  }

  /** Whether the person has joined this huddle from another sign-in since `session` did. */
  movedFrom(channelId: ID, userId: ID, session: string): boolean {
    const last = this.entries.get(`${channelId} ${userId}`);
    return last !== undefined && last.session !== session;
  }
}
