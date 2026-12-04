/**
 * Message rules (K25): words the workspace does not allow, links from guests
 * and mention spam, which the server checks on every post and edit. A module
 * of its own, so only Workspace settings and the server load it.
 */

/** What a listed word does to a message that has it: refuses it, or lets it go and reports it. */
export type WordAction = "block" | "flag";

/** The longest word or phrase the list takes, and how many it holds. */
export const MESSAGE_RULE_WORD_MAX = 100;
export const MESSAGE_RULE_WORDS_MAX = 200;
/** The most mentions a limit can allow in one message; a limit is at least one. */
export const MESSAGE_RULE_MENTIONS_MAX = 50;

export interface MessageRules {
  /** Words and phrases, each matched as a whole word, whatever its case. */
  words: string[];
  wordAction: WordAction;
  /** Guests send no links, only members do. */
  linksFromMembersOnly: boolean;
  /** The most people and groups one message may mention, or null for no limit. */
  maxMentions: number | null;
  /** Whether apps meet these rules too; by default they do not. */
  appsFollowRules: boolean;
}

export const DEFAULT_MESSAGE_RULES: MessageRules = {
  words: [],
  wordAction: "block",
  linksFromMembersOnly: false,
  maxMentions: null,
  appsFollowRules: false,
};
