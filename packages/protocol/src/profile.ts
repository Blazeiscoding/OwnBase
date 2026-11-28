import { BROADCAST_MENTION, CHANNEL_MENTION, GROUP_MENTION, USER_MENTION } from "./format.js";

/*
 * The parts of a profile beyond a name and a status (K27). Each is optional,
 * and empty means not given.
 */
export const PRONOUNS_MAX = 40;
export const TITLE_MAX = 80;
/** About is mrkdwn, so it may be bold or hold a link, but it never mentions anyone. */
export const ABOUT_MAX = 500;
/** Only members see a phone number, never guests. */
export const PHONE_MAX = 32;

/** Pronouns, a title or a phone number: one line, its spaces and line breaks one space each. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * About as it is kept: a mention in it is written out as the words it shows,
 * so a profile never notifies anyone or names a room's members.
 */
export function aboutText(text: string): string {
  return text
    .replace(GROUP_MENTION, (_token, id: string, label?: string) => label || `@${id}`)
    .replace(USER_MENTION, "@$1")
    .replace(CHANNEL_MENTION, "#$1")
    .replace(BROADCAST_MENTION, "@$1")
    .trim();
}
