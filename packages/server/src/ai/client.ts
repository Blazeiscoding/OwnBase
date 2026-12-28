import { OutboundError, postToUrl, type OutboundResponse } from "../outbound.js";

/**
 * One request to a server that answers as OpenAI's chat completions API does
 * (K30): Ollama, llama.cpp's server, vLLM, LM Studio, OpenAI and many others.
 * Not streamed: a summary is shown whole.
 */

/** Where the model is, as an owner or admin set it. */
export interface ModelConnection {
  /** Up to and including `/v1`, such as `http://localhost:11434/v1`. */
  address: string;
  model: string;
  key: string | null;
}

export interface ChatTurn {
  role: "system" | "user";
  content: string;
}

/** A model's answer could not be had; the words say why, for whoever set it up or asked. */
export class ModelProblem extends Error {}

/** How long a model may take: a small model on a laptop can need most of this for a long thread. */
const MODEL_TIMEOUT_MS = 90_000;
/** The most of an answer read. An answer is a few hundred words at most. */
const ANSWER_MAX_BYTES = 1024 * 1024;

/** The address as the server will call it, or what is wrong with it in plain words. */
export function readModelAddress(text: string): { url: URL } | { problem: string } {
  const whole =
    "That address does not work. Enter the whole address, starting with http:// or https://, such as http://localhost:11434/v1.";
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return { problem: whole };
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password)
    return { problem: whole };
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "");
  return { url };
}

/** The host the settings and the privacy line name: where the words go. */
export function modelHost(address: string): string {
  const read = readModelAddress(address);
  return "url" in read ? read.url.host : address;
}

/** What a reasoning model thinks before it answers, which some servers leave in the answer. */
const THINKING = /<think>[\s\S]*?<\/think>/g;
/** Thinking that was cut before it ended, so no answer follows it. */
const THINKING_CUT = /^\s*<think>[\s\S]*$/;

/**
 * Room for a model to think in, on top of its answer, where its thinking
 * counts towards the limit: what OpenAI's reasoning guide says to keep.
 */
const THINKING_ROOM_TOKENS = 25_000;
/** The most of a refusal's words looked at for the name of a field. */
const REFUSAL_CHARS_READ = 2000;

/** The fields of a request that not every server takes. */
interface AnswerLimits {
  max_tokens?: number;
  /** In place of `max_tokens` where that is refused; thinking counts towards it. */
  max_completion_tokens?: number;
  temperature?: number;
}

/** What the server says when a model is on a private address it does not call. */
const privateProblem = (host: string) =>
  `The model at ${host} is on a private network, and this server only calls models at public addresses.`;

/** What an error answer says of itself; its words are only looked at here, never shown or logged. */
function readRefusal(body: string): { code: unknown; param: unknown; words: string } {
  let error: { code?: unknown; param?: unknown; message?: unknown } | null | undefined;
  try {
    error = (JSON.parse(body) as { error?: typeof error } | null)?.error;
  } catch {
    // Not JSON: its words may still name the field.
  }
  const words = typeof error?.message === "string" ? error.message : body;
  return { code: error?.code, param: error?.param, words: words.slice(0, REFUSAL_CHARS_READ) };
}

/**
 * The limits to ask with again when the server refused one of these for its
 * name, or null when it refused something else. Each is given up once, so
 * this ends.
 */
function withoutRefused(limits: AnswerLimits, answer: OutboundResponse): AnswerLimits | null {
  if (answer.status !== 400 && answer.status !== 422) return null;
  const { param, words } = readRefusal(answer.body);
  const names = (field: string) =>
    typeof param === "string" && param ? param === field : new RegExp(`\\b${field}\\b`).test(words);
  if (limits.max_tokens !== undefined && names("max_tokens"))
    // A model that takes only the newer field thinks first, and such models
    // refuse a temperature of one's own as well.
    return { max_completion_tokens: limits.max_tokens + THINKING_ROOM_TOKENS };
  if (limits.temperature !== undefined && names("temperature"))
    return { ...limits, temperature: undefined };
  return null;
}

/** Why the model's server gave no answer, from its status and the code it gave. */
function statusProblem(
  connection: ModelConnection,
  host: string,
  answer: OutboundResponse,
): string | null {
  const { status } = answer;
  if (status >= 200 && status <= 299) return null;
  if (status === 410 || readRefusal(answer.body).code === "model_not_found")
    return `The server at ${host} has no model called ${connection.model} for this workspace. It may have been retired. An owner or admin can choose another in Workspace settings → AI.`;
  if (status === 401 || status === 403)
    return `The model's server at ${host} refused the key. Check the key.`;
  if (status === 404)
    return `The server at ${host} has no model called ${connection.model}, or the address is wrong. Check both. The address usually ends in /v1.`;
  if (status === 429)
    return `The model's server at ${host} is busy or over its limit. Try again in a moment.`;
  return `The model's server at ${host} answered with an error (${status}). Try again later.`;
}

/** The model's words, and whether thinking took room they needed. */
function readAnswer(host: string, body: string): { words: string; short: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    parsed = null;
  }
  const { choices, usage } = (parsed ?? {}) as {
    choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
    usage?: { completion_tokens_details?: { reasoning_tokens?: unknown } | null } | null;
  };
  const choice = choices?.[0];
  // Null is an answer without words, as when the limit came first.
  const content = choice?.message?.content === null ? "" : choice?.message?.content;
  if (typeof content !== "string")
    throw new ModelProblem(
      `The server at ${host} answered, but not as an OpenAI-compatible server does. Check that the address ends in /v1.`,
    );
  const cut = choice?.finish_reason === "length";
  const answered = content.replace(THINKING, "");
  const words = (cut ? answered.replace(THINKING_CUT, "") : answered).trim();
  const thought = Number(usage?.completion_tokens_details?.reasoning_tokens) > 0;
  return { words, short: cut && (!words || thought) };
}

/**
 * Asks the model once and gives back its words. Private addresses are allowed
 * unless `allowPrivate` is false: an owner or admin chose this one, and a
 * model on the same machine or the local network, such as Ollama, is the
 * usual case.
 *
 * The first request is the one every such server knows. Only the server's own
 * answer changes it: a field it refuses by name is left out or replaced, and
 * a model that thought until its limit gets more room once. That is three
 * requests at most, all within `timeoutMs`.
 */
export async function askModel(
  connection: ModelConnection,
  turns: ChatTurn[],
  opts: { maxTokens: number; signal?: AbortSignal; timeoutMs?: number; allowPrivate?: boolean },
): Promise<string> {
  const host = modelHost(connection.address);
  const read = readModelAddress(connection.address);
  if ("problem" in read) throw new ModelProblem(read.problem);
  const url = `${read.url.toString().replace(/\/+$/, "")}/chat/completions`;
  const timeoutMs = opts.timeoutMs ?? MODEL_TIMEOUT_MS;
  const until = Date.now() + timeoutMs;

  const send = async (limits: AnswerLimits): Promise<OutboundResponse> => {
    try {
      return await postToUrl(
        url,
        JSON.stringify({ model: connection.model, messages: turns, ...limits, stream: false }),
        "application/json",
        {
          allowPrivate: opts.allowPrivate ?? true,
          timeoutMs: Math.max(1, until - Date.now()),
          maxBytes: ANSWER_MAX_BYTES,
          signal: opts.signal,
          headers: connection.key ? { authorization: `Bearer ${connection.key}` } : {},
        },
      );
    } catch (err) {
      if (err instanceof OutboundError && err.code === "blocked_host")
        throw new ModelProblem(privateProblem(host));
      if (err instanceof OutboundError && err.code === "timeout")
        throw new ModelProblem(
          `The model at ${host} did not answer within ${Math.round(timeoutMs / 1000)} seconds. Try again, or choose a smaller model.`,
        );
      if (err instanceof OutboundError && err.code === "too_large")
        throw new ModelProblem(`The model at ${host} sent back more than expected.`);
      throw new ModelProblem(
        `The model at ${host} could not be reached. Check the address, and that the model's server is running.`,
      );
    }
  };

  const answerOf = (answer: OutboundResponse) => {
    const problem = statusProblem(connection, host, answer);
    if (problem) throw new ModelProblem(problem);
    return readAnswer(host, answer.body);
  };

  let limits: AnswerLimits = { max_tokens: opts.maxTokens, temperature: 0.2 };
  let answer = await send(limits);
  for (let next; (next = withoutRefused(limits, answer)); answer = await send(limits))
    limits = next;
  let { words, short } = answerOf(answer);
  if (short && limits.max_tokens !== undefined) {
    const max_tokens = opts.maxTokens + THINKING_ROOM_TOKENS;
    try {
      const roomier = answerOf(await send({ ...limits, max_tokens }));
      words = roomier.words || words;
      short = roomier.short;
    } catch (err) {
      // No room for more: the words it had, if any, are still the answer.
      if (!(err instanceof ModelProblem)) throw err;
    }
  }
  if (words) return words;
  throw new ModelProblem(
    short
      ? `The model at ${host} used up its limit thinking and wrote no answer. Try again, or choose a model that thinks less.`
      : `The model at ${host} answered with nothing.`,
  );
}

/** The most of a transcription's answer read: 30 seconds of speech is a few hundred words. */
const TRANSCRIPT_MAX_BYTES = 256 * 1024;

/**
 * Writes down one piece of someone's voice (K30b) with a server that answers
 * as OpenAI's `/audio/transcriptions` does, such as faster-whisper or
 * Speaches. The audio goes as a form upload; the words come back as JSON.
 */
export async function transcribe(
  connection: ModelConnection,
  audio: { bytes: Buffer; mime: string },
  opts: { signal?: AbortSignal; timeoutMs?: number; allowPrivate?: boolean },
): Promise<string> {
  const host = modelHost(connection.address);
  const read = readModelAddress(connection.address);
  if ("problem" in read) throw new ModelProblem(read.problem);
  const url = `${read.url.toString().replace(/\/+$/, "")}/audio/transcriptions`;
  const boundary = `ownbase-${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const field = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const extension = audio.mime === "audio/ogg" ? "ogg" : "webm";
  const body = Buffer.concat([
    Buffer.from(
      field("model", connection.model) +
        field("response_format", "json") +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.${extension}"\r\nContent-Type: ${audio.mime}\r\n\r\n`,
      "utf8",
    ),
    audio.bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
  ]);
  let answer;
  try {
    answer = await postToUrl(url, body, `multipart/form-data; boundary=${boundary}`, {
      allowPrivate: opts.allowPrivate ?? true,
      timeoutMs: opts.timeoutMs ?? MODEL_TIMEOUT_MS,
      maxBytes: TRANSCRIPT_MAX_BYTES,
      signal: opts.signal,
      headers: connection.key ? { authorization: `Bearer ${connection.key}` } : {},
    });
  } catch (err) {
    if (err instanceof OutboundError && err.code === "blocked_host")
      throw new ModelProblem(
        `The transcription server at ${host} is on a private network, and this server only calls servers at public addresses.`,
      );
    if (err instanceof OutboundError && err.code === "timeout")
      throw new ModelProblem(`The transcription server at ${host} did not answer in time.`);
    throw new ModelProblem(
      `The transcription server at ${host} could not be reached. Check the address, and that it is running.`,
    );
  }
  if (answer.status === 401 || answer.status === 403)
    throw new ModelProblem(`The transcription server at ${host} refused the key.`);
  if (answer.status === 404)
    throw new ModelProblem(
      `The server at ${host} has no transcription model called ${connection.model}, or the address is wrong.`,
    );
  if (answer.status < 200 || answer.status > 299)
    throw new ModelProblem(
      `The transcription server at ${host} answered with an error (${answer.status}).`,
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    parsed = null;
  }
  const text = (parsed as { text?: unknown } | null)?.text;
  if (typeof text !== "string")
    throw new ModelProblem(
      `The server at ${host} answered, but not as an OpenAI-compatible transcription server does.`,
    );
  return text.trim();
}
