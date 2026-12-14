import { OutboundError, postToUrl } from "../outbound.js";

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
export const MODEL_TIMEOUT_MS = 90_000;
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

/** What the server says when a model is on a private address it does not call. */
const privateProblem = (host: string) =>
  `The model at ${host} is on a private network, and this server only calls models at public addresses.`;

/**
 * Asks the model once and gives back its words. Private addresses are allowed
 * unless `allowPrivate` is false: an owner or admin chose this one, and a
 * model on the same machine or the local network, such as Ollama, is the
 * usual case.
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
  let answer;
  try {
    answer = await postToUrl(
      url,
      JSON.stringify({
        model: connection.model,
        messages: turns,
        max_tokens: opts.maxTokens,
        temperature: 0.2,
        stream: false,
      }),
      "application/json",
      {
        allowPrivate: opts.allowPrivate ?? true,
        timeoutMs: opts.timeoutMs ?? MODEL_TIMEOUT_MS,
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
        `The model at ${host} did not answer within ${Math.round((opts.timeoutMs ?? MODEL_TIMEOUT_MS) / 1000)} seconds. Try again, or choose a smaller model.`,
      );
    if (err instanceof OutboundError && err.code === "too_large")
      throw new ModelProblem(`The model at ${host} sent back more than expected.`);
    throw new ModelProblem(
      `The model at ${host} could not be reached. Check the address, and that the model's server is running.`,
    );
  }
  if (answer.status === 401 || answer.status === 403)
    throw new ModelProblem(`The model's server at ${host} refused the key. Check the key.`);
  if (answer.status === 404)
    throw new ModelProblem(
      `The server at ${host} has no model called ${connection.model}, or the address is wrong. Check both. The address usually ends in /v1.`,
    );
  if (answer.status === 429)
    throw new ModelProblem(
      `The model's server at ${host} is busy or over its limit. Try again in a moment.`,
    );
  if (answer.status < 200 || answer.status > 299)
    throw new ModelProblem(
      `The model's server at ${host} answered with an error (${answer.status}). Try again later.`,
    );
  let body: unknown;
  try {
    body = JSON.parse(answer.body);
  } catch {
    body = null;
  }
  const content = (body as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]
    ?.message?.content;
  if (typeof content !== "string")
    throw new ModelProblem(
      `The server at ${host} answered, but not as an OpenAI-compatible server does. Check that the address ends in /v1.`,
    );
  const words = content.replace(THINKING, "").trim();
  if (!words) throw new ModelProblem(`The model at ${host} answered with nothing.`);
  return words;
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
