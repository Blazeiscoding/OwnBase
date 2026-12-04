import {
  groupMentionsIn,
  isAdministrator,
  isRoom,
  userMentionsIn,
  type ID,
  type MessageRules,
} from "@ownbase/protocol";
import { HttpError } from "../httpError.js";
import type { Store } from "../store.js";
import type { Poster } from "./posting.js";

/** Which of the workspace's message rules (K25) a refused message broke. */
export type BrokenRule = "word" | "links" | "mentions";

/** A refusal by one of the workspace's message rules, which the audit history counts. */
export class RuleRefusal extends HttpError {
  constructor(
    readonly rule: BrokenRule,
    code: "word_not_allowed" | "links_not_allowed" | "too_many_mentions",
    words: string,
  ) {
    super(403, code, words);
  }
}

/** What a message says and who sends it, for the workspace's message rules. */
export interface ContentAttempt {
  poster: Poster;
  /** The person, or the app's bot, it is from. */
  userId: ID;
  text: string;
  /** For an edit: the words it replaces, so a listed word already there is not flagged again. */
  before?: string;
}

// An address the app shows as a link, or one written to be typed in. Matched
// in code as well, since code is still copied from.
const LINK = /\bhttps?:\/\/|\bwww\./i;
// A word's edge: no letter, digit or underscore on that side, in any script.
const EDGE_BEFORE = "(?<![\\p{L}\\p{N}\\p{M}_])";
const EDGE_AFTER = "(?![\\p{L}\\p{N}\\p{M}_])";

/** Text as the word list compares it: one form for each letter, whatever its case. */
const comparable = (text: string): string => text.normalize("NFKC").toLowerCase();

let compiled: { key: string; patterns: { word: string; pattern: RegExp }[] } | null = null;

/**
 * Each listed word as a pattern for itself as a whole word, any spacing
 * between a phrase's words matching. Built again only when the list changes.
 */
function wordPatterns(words: readonly string[]): { word: string; pattern: RegExp }[] {
  const key = JSON.stringify(words);
  if (compiled?.key === key) return compiled.patterns;
  const patterns = words.map((word) => {
    const escaped = comparable(word.trim())
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\s+/g, "\\s+");
    return { word, pattern: new RegExp(`${EDGE_BEFORE}${escaped}${EDGE_AFTER}`, "u") };
  });
  compiled = { key, patterns };
  return patterns;
}

/** The first listed word `text` has, as the list spells it, or null. */
export function listedWordIn(words: readonly string[], text: string): string | null {
  if (words.length === 0) return null;
  const said = comparable(text);
  for (const { word, pattern } of wordPatterns(words)) if (pattern.test(said)) return word;
  return null;
}

/** How many people and groups a message mentions, each once. */
export const mentionCount = (text: string): number =>
  userMentionsIn(text).size + groupMentionsIn(text).size;

/**
 * Whether the rules hold `poster` at all. Owners and admins are not held to
 * them, as Discord's AutoMod leaves out those who manage the server; apps are
 * when the rules say so. The workspace's own welcome, and a message from the
 * other workspace of a shared channel (K32, held to that workspace's rules),
 * never are.
 */
function heldToRules(store: Store, rules: MessageRules, attempt: ContentAttempt): boolean {
  switch (attempt.poster.kind) {
    case "person":
      return !isAdministrator(store.people.get(attempt.userId)?.role);
    case "bot":
    case "webhook":
    case "appReply":
      return rules.appsFollowRules;
    case "remote":
    case "workspace":
      return false;
  }
}

/**
 * Checks a message, or an edit's new words, against the workspace's message
 * rules (K25). Refuses with a `RuleRefusal`, or gives back the listed word
 * that flags it for the admins when the list flags rather than blocks, or null.
 */
export function checkMessageContent(store: Store, attempt: ContentAttempt): string | null {
  const rules = store.settings.get("messageRules");
  if (!heldToRules(store, rules, attempt)) return null;
  const { text } = attempt;
  const word = listedWordIn(rules.words, text);
  if (word !== null && rules.wordAction === "block")
    throw new RuleRefusal(
      "word",
      "word_not_allowed",
      "Your message has a word this workspace does not allow.",
    );
  if (
    rules.linksFromMembersOnly &&
    attempt.poster.kind === "person" &&
    store.people.get(attempt.userId)?.role === "guest" &&
    LINK.test(text)
  )
    throw new RuleRefusal(
      "links",
      "links_not_allowed",
      "Guests can't send links in this workspace. Remove the link to send this.",
    );
  if (rules.maxMentions !== null && mentionCount(text) > rules.maxMentions)
    throw new RuleRefusal(
      "mentions",
      "too_many_mentions",
      rules.maxMentions === 1
        ? "A message here can mention one person at most."
        : `A message here can mention ${rules.maxMentions} people at most.`,
    );
  if (word === null) return null;
  // An edit that keeps a flagged word it already had was reported for it then.
  if (attempt.before !== undefined && listedWordIn([word], attempt.before) !== null) return null;
  return word;
}

/**
 * Runs `work`, and counts a message rule's refusal from it in the audit
 * history. Call it outside the transaction the refusal rolls back.
 */
export function auditingRuleRefusals<T>(
  store: Store,
  who: { userId: ID; channelId: ID },
  work: () => T,
): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof RuleRefusal) recordRuleRefusal(store, err, who.userId, who.channelId);
    throw err;
  }
}

/**
 * Counts a refusal in the audit history (K25): who, where and which rule,
 * never the words. Written after the refused change rolled back, on its own.
 */
function recordRuleRefusal(store: Store, refusal: RuleRefusal, userId: ID, channelId: ID): void {
  const channel = store.channels.get(channelId);
  store.audit.record({
    actorId: userId,
    action: "message.blocked_by_rule",
    targetType: "channel",
    targetId: channelId,
    details: {
      rule: refusal.rule,
      ...(channel?.name && isRoom(channel.type) ? { name: channel.name } : {}),
    },
  });
}
