import type { ChatTurn } from "./client.js";

/**
 * Every prompt the workspace's model is sent (K30), short and in one place.
 * Each tells the model to answer in the reader's language and to write no
 * greeting. What it answers is shown as mrkdwn, never as HTML.
 */

/** A language tag's name in English, which every model reads; the tag itself if unknown. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

/** One numbered message as the model reads it. */
export interface PromptLine {
  n: number;
  author: string;
  text: string;
  /** Names of files shared with it; their contents are never sent. */
  files: string[];
}

/**
 * Message words as a person reads them: mentions as names, links as their
 * words. The model is not given ids it would only repeat.
 */
export function plainWords(
  text: string,
  names: { user: (id: string) => string | null; channel: (id: string) => string | null },
): string {
  return text.replace(/<([^<>\s][^<>]*)>/g, (whole, inside: string) => {
    const [target, label] = inside.split("|", 2) as [string, string | undefined];
    if (target.startsWith("@")) return `@${names.user(target.slice(1)) ?? "someone"}`;
    if (target.startsWith("#")) return `#${names.channel(target.slice(1)) ?? "a channel"}`;
    if (target.startsWith("!subteam^")) return label ?? "@a group";
    if (target.startsWith("!")) return `@${target.slice(1)}`;
    if (/^(https?|mailto):/i.test(target)) return label ? `${label} (${target})` : target;
    return whole;
  });
}

const lineOf = (line: PromptLine) =>
  `[${line.n}] ${line.author}: ${line.text}${line.files.length ? ` (shared files: ${line.files.join(", ")})` : ""}`;

/** A summary of numbered messages, citing them by number. */
export function summaryTurns(input: {
  where: string;
  thread: boolean;
  lines: PromptLine[];
  language: string;
}): ChatTurn[] {
  return [
    {
      role: "system",
      content: [
        `You summarise ${input.thread ? "a thread" : "messages"} from a team chat for one reader.`,
        `Write in ${languageName(input.language)}. No greeting, no introduction, no closing line.`,
        "Be brief: a few short points, each on its own line starting with '- '. Lead with decisions, questions still open and anything asked of people.",
        "Name people as the messages do. After a point taken from a message, put that message's number in square brackets, like [3]. Use only numbers from the messages given.",
        "You may use *bold* and _italic_. No headings, no tables, no HTML.",
      ].join("\n"),
    },
    {
      role: "user",
      content: `${input.thread ? "Thread" : "Messages"} in ${input.where}, oldest first:\n\n${input.lines.map(lineOf).join("\n")}`,
    },
  ];
}

/** Call notes (K30b): what was said in a call, as a summary with decisions and action items. */
export function notesTurns(input: { where: string; transcript: string }): ChatTurn[] {
  return [
    {
      role: "system",
      content: [
        "You write the notes of a team call from its transcript.",
        "Write in the language the call was held in. No greeting, no introduction, no closing line.",
        "First a short summary of a few lines. Then *Decisions*, and then *Action items*, each with points on their own lines starting with '- ', naming who does what where the transcript says. Leave a part out when there is nothing for it.",
        "Use only what the transcript says. You may use *bold* and _italic_. No headings, no tables, no HTML.",
      ].join("\n"),
    },
    { role: "user", content: `Transcript of a call in ${input.where}:\n\n${input.transcript}` },
  ];
}

/** One message's words in another language, its marks kept. */
export function translationTurns(text: string, language: string): ChatTurn[] {
  return [
    {
      role: "system",
      content: [
        `Translate the user's chat message into ${languageName(language)}.`,
        "Answer with the translation alone: no notes, no quotes, no greeting.",
        "Keep anything inside angle brackets, such as <@U123> or <https://example.com|a link>, exactly as it is. Keep names, code, emoji and formatting marks such as *bold* and _italic_.",
        "If it is already in that language, answer with it unchanged.",
      ].join("\n"),
    },
    { role: "user", content: text },
  ];
}

/** The settings' test: as small a request as there can be. */
export const TEST_TURNS: ChatTurn[] = [
  { role: "system", content: "Answer in at most five words." },
  { role: "user", content: "Say hello to the team." },
];
