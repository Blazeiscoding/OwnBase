/*
 * AI with the workspace's own model (K30): off until an owner or admin gives
 * the address of a server that answers as OpenAI's chat API does, such as
 * Ollama on the same machine, and a model. Each person's summaries and
 * translations are theirs alone: nothing is posted, and nothing is sent to the
 * model until someone asks. The key, when one is needed, stays on the server.
 */

/** The longest address, model name and key the settings keep. */
export const AI_ADDRESS_MAX = 500;
export const AI_MODEL_MAX = 200;
export const AI_KEY_MAX = 500;

/** The most messages, and characters of them, one summary sends to the model; the newest are kept. */
export const AI_SUMMARY_MESSAGES_MAX = 300;
export const AI_SUMMARY_CHARS_MAX = 24_000;

/** What Summarise recent covers: the last day, or the last hundred messages, whichever is fewer. */
export const AI_RECENT_MS = 24 * 60 * 60 * 1000;
export const AI_RECENT_MESSAGES = 100;

/** What every member knows while AI is on: which features they may use. Never the address or key. */
export interface AiOn {
  summaries: boolean;
  translation: boolean;
  /** Call notes (K30b): a transcription address is set, so a call can take notes. */
  notes: boolean;
}

/** Workspace settings → AI, as the owner and admins see it. The key is never sent back. */
export interface AiSettings {
  enabled: boolean;
  /** The OpenAI-compatible address, up to and including `/v1`, or null when none was given. */
  address: string | null;
  model: string;
  /** Whether a key is kept on the server. */
  keySaved: boolean;
  summaries: boolean;
  translation: boolean;
  /**
   * Where call notes are transcribed (K30b): an OpenAI-compatible server with
   * `/audio/transcriptions`, such as faster-whisper or Speaches. Null: no notes.
   */
  transcriptionAddress: string | null;
  transcriptionModel: string;
}

/** What the settings' test heard: the model's reply, or why there was none, in plain words. */
export type AiTestResult = { ok: true; reply: string } | { ok: false; problem: string };

/** A message a summary names by its number, so the reader can jump to it. */
export interface AiSource {
  /** The number the model was given it under, as `[n]` in the summary's words. */
  n: number;
  messageId: string;
  channelId: string;
  /** The thread it is a reply in, if it is one. */
  threadRootId: string | null;
}

/** A summary for one person, of what they can read now. */
export interface AiSummary {
  /** The model's words, mrkdwn, with `[n]` where it names a message. */
  text: string;
  /** The messages its words name that were sent to it; numbers it made up are left out. */
  sources: AiSource[];
  /** How many messages it covers, from how many people, since when. */
  messages: number;
  people: number;
  since: number;
  /** Older messages were left out to stay within what one summary sends. */
  cut: boolean;
}

/** One message in another language, for the person who asked. */
export interface AiTranslation {
  messageId: string;
  /** The language asked for, as a BCP 47 tag such as `en-GB`. */
  language: string;
  text: string;
}

/**
 * Call notes (K30b): each person who chose Include me records only their own
 * microphone and sends it in pieces this long, at most this large.
 */
export const AI_NOTES_CHUNK_MS = 30_000;
export const AI_NOTES_CHUNK_MAX_BYTES = 450_000;

/**
 * Notes being taken in a call, as everyone who can see the call is told.
 * Nobody's voice is sent until they choose Include me; whoever chose Leave
 * out my voice, or has not chosen, appears in the notes only as having joined.
 */
export interface HuddleNotes {
  channelId: string;
  startedBy: string;
  startedAt: number;
  /** Where voices go to be written down, as the banner names it. */
  host: string;
  /** Who chose Include me, and who chose Leave out my voice. */
  included: string[];
  leftOut: string[];
}
