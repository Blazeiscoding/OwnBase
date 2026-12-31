import {
  endpoints,
  type AiSettings,
  type AiSettingsBody,
  type AiSummary,
  type AiSummaryBody,
  type AiTestBody,
  type AiTestResult,
  type ID,
} from "@ownbase/protocol";
import { answerOf, refusalReason } from "./answers.js";
import { ApiError, type Api } from "./api.js";
import type { WorkspaceClient } from "./workspace.js";

const actions = new WeakMap<WorkspaceClient, AiActions>();

/**
 * The workspace's AI (K30), made the first time it is wanted, so a client that
 * never asks for a summary, a translation or the settings never loads it.
 */
export function aiFor(client: WorkspaceClient): AiActions {
  let made = actions.get(client);
  if (!made) {
    made = new AiActions(client.api);
    actions.set(client, made);
  }
  return made;
}

/** Refusals whose words the server wrote for the person who asked: the model's problem, or a limit. */
const SAID_BY_SERVER = new Set([
  "ai_failed",
  "ai_busy",
  "ai_off",
  "too_many_requests",
  "nothing_to_summarise",
]);

/** Why a request to the workspace's AI failed, as a sentence to show. */
export function aiProblem(error: Error, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  if (error.code === "confirm_cancelled") return "";
  if (SAID_BY_SERVER.has(error.code) && /\s/.test(error.message)) return error.message;
  return refusalReason(error) ?? fallback;
}

/** A translation, or why there is none, in words to show. */
export type TranslationAnswer = { text: string } | { problem: string };

/** The language this person reads the app in, which summaries and translations are written in. */
export function readerLanguage(): string {
  const tag = typeof navigator === "undefined" ? "" : navigator.language;
  return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(tag) ? tag : "en";
}

/**
 * Summaries and translations from the workspace's own model, for this person
 * alone, and the settings for the owner and admins. Translations are kept for
 * as long as the workspace is open, so showing one again asks nothing.
 */
export class AiActions {
  private translations = new Map<string, Promise<TranslationAnswer>>();

  constructor(private readonly api: Api) {}

  settings(): Promise<AiSettings | ApiError> {
    return answerOf(async () => (await this.api.call(endpoints.aiSettings)).settings);
  }

  save(body: AiSettingsBody): Promise<AiSettings | ApiError> {
    return answerOf(async () => (await this.api.call(endpoints.setAiSettings, { body })).settings);
  }

  async test(body: AiTestBody): Promise<AiTestResult> {
    const answer = await answerOf(() => this.api.call(endpoints.testAiSettings, { body }));
    return answer instanceof ApiError
      ? {
          ok: false,
          problem: aiProblem(
            answer,
            "The test could not reach the workspace's server. Check your connection.",
          ),
        }
      : answer;
  }

  summarise(
    body: Omit<AiSummaryBody, "language">,
    signal?: AbortSignal,
  ): Promise<AiSummary | ApiError> {
    return answerOf(() =>
      this.api.call(
        endpoints.summarise,
        { body: { ...body, language: readerLanguage() } },
        { signal },
      ),
    );
  }

  /**
   * One message in this person's language; asked once, then kept until it is
   * edited (`version`, when it was). A failure is asked again next time.
   */
  translate(messageId: ID, version = 0): Promise<TranslationAnswer> {
    const language = readerLanguage();
    const key = `${messageId} ${version} ${language}`;
    let held = this.translations.get(key);
    if (!held) {
      held = answerOf(() =>
        this.api.call(endpoints.translate, { body: { messageId, language } }),
      ).then((answer) => {
        if (!(answer instanceof ApiError)) return { text: answer.text };
        this.translations.delete(key);
        return {
          problem: aiProblem(answer, "The message could not be translated just now. Try again."),
        };
      });
      this.translations.set(key, held);
    }
    return held;
  }
}
