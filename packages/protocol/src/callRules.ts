import type { ID } from "./entities.js";

// What both ends of a call go by that needs no schema. huddle.ts builds its
// schemas with zod, so joining a call from there would load all of zod
// (92 kB) for these few lines; scripts/check-web-bundle.mjs fails if it does.

/**
 * The kinds of route ICE can find to a device: on its own network (`host`),
 * its public address as a STUN server saw it (`srflx`), one learnt from the
 * other side's checks (`prflx`), and one through a TURN relay (`relay`).
 */
export const CANDIDATE_KINDS = ["host", "srflx", "prflx", "relay"] as const;
export type CandidateKind = (typeof CANDIDATE_KINDS)[number];

/** The least time between two of one person's reactions in a huddle; the server drops the rest (K17). */
export const HUDDLE_REACTION_MS = 400;

const REJOIN = "rejoin-";

/**
 * How a device asks to go on with a huddle it is still in after its connection
 * to the server dropped, rather than to join it: its connections to the others
 * may still be up. Every released app names the request this way, so the
 * prefix cannot change.
 */
export const rejoinRequestId = (attempt: number, count: number): string =>
  `${REJOIN}${attempt}-${count}`;

/** Whether a request to join a huddle goes on with it, by `rejoinRequestId`. */
export const isRejoin = (requestId: string): boolean => requestId.startsWith(REJOIN);

/**
 * Whether a reaction in a huddle is an emoji, a workspace's `:name:` or one
 * the system draws, and not words, which would float over the call as text.
 */
export function isCallReaction(emoji: string): boolean {
  return (
    /^:[a-z0-9_-]{1,32}:$/.test(emoji) ||
    (emoji.length <= 32 &&
      // A letter only as an emoji's base, like ℹ️.
      !/\s|\p{L}(?!️)/u.test(emoji) &&
      /[\p{Extended_Pictographic}\p{Regional_Indicator}⃣]/u.test(emoji))
  );
}

/**
 * Deterministic tie-break for who sends the offer, so two peers learning about
 * each other at the same moment don't both offer (WebRTC "glare").
 */
export function shouldInitiateOffer(selfId: ID, otherId: ID): boolean {
  return selfId < otherId;
}
