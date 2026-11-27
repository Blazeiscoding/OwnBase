import { VOICE_MAX_MS, VOICE_WAVEFORM_POINTS, type VoiceNote } from "@ownbase/protocol";
import {
  levelMeter,
  openMicrophone,
  unsupported,
  type MicrophoneOpeners,
  type MicrophoneSettings,
} from "./devices.js";

/** A way to record sound that a browser may offer: what to ask its recorder for, and the file it makes. */
export interface VoiceFormat {
  recorderType: string;
  fileType: string;
  extension: string;
}

/**
 * Opus in WebM first, as Chromium and Firefox record it, then AAC in MP4,
 * which WebKit records where it offers nothing else. Ogg is a last resort.
 */
export const VOICE_FORMATS: readonly VoiceFormat[] = [
  { recorderType: "audio/webm;codecs=opus", fileType: "audio/webm", extension: "webm" },
  { recorderType: "audio/mp4;codecs=mp4a.40.2", fileType: "audio/mp4", extension: "m4a" },
  { recorderType: "audio/mp4", fileType: "audio/mp4", extension: "m4a" },
  { recorderType: "audio/ogg;codecs=opus", fileType: "audio/ogg", extension: "ogg" },
];

/** The first format this browser's recorder says it can make, or null where it has no recorder. */
export function voiceFormat(
  isTypeSupported: ((type: string) => boolean) | undefined = recorderClass()?.isTypeSupported?.bind(
    recorderClass(),
  ),
): VoiceFormat | null {
  if (!isTypeSupported) return null;
  return VOICE_FORMATS.find((format) => isTypeSupported(format.recorderType)) ?? null;
}

function recorderClass(): typeof MediaRecorder | undefined {
  return (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
}

/** Whether this browser can record a voice message at all. */
export function canRecordVoice(): boolean {
  return (
    recorderClass() !== undefined &&
    voiceFormat() !== null &&
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia
  );
}

/**
 * Loudness samples taken while recording, as `points` values from 0 to 100:
 * the loudest sample in each stretch, against the loudest of all. A short
 * recording repeats its samples to fill every point.
 */
export function waveformOf(levels: readonly number[], points = VOICE_WAVEFORM_POINTS): number[] {
  if (levels.length === 0) return Array.from({ length: points }, () => 0);
  const peaks = Array.from({ length: points }, (_, i) => {
    const from = Math.floor((i * levels.length) / points);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / points));
    let peak = 0;
    for (let j = from; j < to; j++) peak = Math.max(peak, levels[j] ?? 0);
    return peak;
  });
  const loudest = Math.max(...peaks);
  // Near silence throughout stays flat rather than blown up to full height.
  const scale = loudest < 0.02 ? 0 : 100 / loudest;
  return peaks.map((peak) => Math.min(100, Math.max(0, Math.round(peak * scale))));
}

/** A voice message as the composer sends it: a sound file that carries its `VoiceNote`. */
export interface VoiceFile extends File {
  readonly voice: VoiceNote;
}

export function voiceFile(blob: Blob, name: string, voice: VoiceNote): VoiceFile {
  return Object.assign(new File([blob], name, { type: blob.type }), { voice });
}

export function voiceOf(file: Blob): VoiceNote | null {
  const voice = (file as Partial<VoiceFile>).voice;
  return voice && typeof voice.durationMs === "number" ? voice : null;
}

/** A file name that says what it is and when, so downloads do not overwrite each other. */
export function voiceFileName(at: Date, format: VoiceFormat): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
  return `Voice message ${day} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.${format.extension}`;
}

/** What a finished recording gave. */
export interface VoiceTake {
  blob: Blob;
  format: VoiceFormat;
  voice: VoiceNote;
  /** Why it ended: asked to, it reached `VOICE_MAX_MS`, or the microphone went. */
  ended: "stopped" | "limit" | "lost";
}

export interface VoiceRecording {
  /** How long it has been recording. */
  elapsedMs(): number;
  /** Ends it; `done` then gives the take. */
  stop(): void;
  /** Ends it and throws the sound away; `done` gives null. */
  cancel(): void;
  done: Promise<VoiceTake | null>;
}

/** How often loudness is sampled, for the live level and the waveform. */
export const VOICE_SAMPLE_MS = 50;

/**
 * Records a voice message from the microphone a call would use, with the
 * same cleaning (see `openMicrophone`), for at most `VOICE_MAX_MS`.
 * `onSample` hears each loudness sample, 0 to 1, as it is taken. Rejects as
 * the browser does, for `captureFailure` to word, and with
 * `NotSupportedError` where it cannot record sound.
 */
export async function startVoiceRecording(
  settings: MicrophoneSettings,
  openers: MicrophoneOpeners,
  {
    onSample = () => {},
    maxMs = VOICE_MAX_MS,
    format = voiceFormat(),
  }: {
    onSample?: (level: number) => void;
    maxMs?: number;
    format?: VoiceFormat | null;
  } = {},
): Promise<VoiceRecording> {
  const Recorder = recorderClass();
  if (!Recorder || !format) throw unsupported("recorder");
  const feed = await openMicrophone(settings, openers);
  let recorder: MediaRecorder;
  try {
    recorder = new Recorder(feed.stream, {
      mimeType: format.recorderType,
      // Plenty for a voice in Opus; AAC rounds it up where it must.
      audioBitsPerSecond: 32_000,
    });
  } catch (err) {
    feed.stop();
    throw err;
  }
  const meter = levelMeter(feed.stream);
  const chunks: Blob[] = [];
  const levels: number[] = [];
  let startedAt = Date.now();
  let endedAt: number | null = null;
  let ended: VoiceTake["ended"] = "stopped";
  let cancelled = false;
  let finished = false;

  let settle!: (take: VoiceTake | null) => void;
  let fail!: (err: unknown) => void;
  const done = new Promise<VoiceTake | null>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });

  // The microphone goes first, so nothing after can keep it open.
  const release = () => {
    clearInterval(timer);
    feed.device?.removeEventListener("ended", lost);
    feed.stop();
    meter?.stop();
  };
  const end = (why: VoiceTake["ended"]) => {
    if (endedAt !== null) return;
    endedAt = Date.now();
    ended = why;
    clearInterval(timer);
    if (recorder.state === "inactive") finish();
    else recorder.stop();
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    release();
    if (cancelled) return settle(null);
    const durationMs = Math.min(maxMs, Math.max(1, (endedAt ?? Date.now()) - startedAt));
    settle({
      blob: new Blob(chunks, { type: format.fileType }),
      format,
      voice: { durationMs, waveform: waveformOf(levels) },
      ended,
    });
  };
  const lost = () => end("lost");

  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  });
  recorder.addEventListener("stop", finish);
  recorder.addEventListener("error", (event) => {
    if (finished) return;
    finished = true;
    release();
    fail((event as Event & { error?: unknown }).error ?? new Error("The recording failed."));
  });
  feed.device?.addEventListener("ended", lost);

  const timer = setInterval(() => {
    const level = meter?.level() ?? 0;
    levels.push(level);
    onSample(level);
    if (Date.now() - startedAt >= maxMs) end("limit");
  }, VOICE_SAMPLE_MS);
  try {
    // A slice each second, so a recorder that fails late still leaves what it heard.
    recorder.start(1000);
  } catch (err) {
    finished = true;
    release();
    throw err;
  }
  startedAt = Date.now();

  return {
    elapsedMs: () => Math.min(maxMs, (endedAt ?? Date.now()) - startedAt),
    stop: () => end("stopped"),
    cancel: () => {
      cancelled = true;
      chunks.length = 0;
      end("stopped");
    },
    done,
  };
}
