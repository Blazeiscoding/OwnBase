/**
 * Slowmode and time outs (K24): the choices offered and how their waits are
 * said. A module of its own, so the app fetches it with the settings and
 * lines that use it rather than on its first screen.
 */

/** The waits Channel details offers for slowmode, in seconds; 0 is off (K24). */
export const SLOWMODE_CHOICES = [0, 5, 30, 60, 300, 900, 3600] as const;

/** A slowmode wait as Channel details and its line say it: "30 seconds", "a minute", "5 minutes". */
export function slowmodeEvery(seconds: number): string {
  if (seconds % 3600 === 0) return seconds === 3600 ? "hour" : `${seconds / 3600} hours`;
  if (seconds % 60 === 0) return seconds === 60 ? "minute" : `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

/** What is left of a slowmode wait, short: "18 s", "4 min 5 s". */
export function slowmodeLeft(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ""}`;
}

/** How long an admin can time someone out for, in seconds: an hour, a day or a week (K24). */
export const TIMEOUT_CHOICES = [3600, 86_400, 604_800] as const;
export type TimeoutSeconds = (typeof TIMEOUT_CHOICES)[number];
export const TIMEOUT_REASON_MAX = 300;

/**
 * Someone timed out by an admin (K24): until then they read, but do not
 * post, react or join calls, and write only to owners and admins.
 */
export interface Timeout {
  /** Epoch ms, by the server's clock, when it ends by itself. */
  until: number;
  /** Why, as the admin wrote it; absent when they gave none. */
  reason?: string;
}
