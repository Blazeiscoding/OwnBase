import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { captureFailure, voiceFile, type VoiceFile } from "@ownbase/client-core";
import {
  startVoiceRecording,
  voiceFileName,
  type VoiceRecording,
  type VoiceTake,
} from "@ownbase/client-core/voice";
import { VOICE_MAX_MS } from "@ownbase/protocol";
import { usePlatform } from "../context.js";
import { callPreferencesOf, microphoneOf } from "../lib/callPreferences.js";
import { noiseFilter } from "../lib/noiseFilter.js";
import { systemMicrophoneOpener } from "../lib/systemMicrophone.js";
import { AudioPlayer, clock } from "./AudioPlayer.js";
import { Button } from "./Button.js";

export type VoicePhase = "starting" | "recording" | "review";

/** How many of the latest level samples the live meter draws. */
const METER_BARS = 28;
/** A hold shorter than this was a tap, not a recording. */
const SHORTEST_HOLD_MS = 600;

/**
 * Records a voice message in the composer (K20), from the microphone and
 * with the cleaning chosen in Voice & video, then lets it be heard, sent or
 * discarded. The composer's microphone button starts it and, by `stop`,
 * ends it: a second click, or letting go after holding on a touchscreen
 * (`hold`). Unmounting throws away whatever it has.
 */
export function VoiceRecorder({
  hold,
  stop,
  onPhase,
  onSend,
  onClose,
}: {
  hold: boolean;
  stop: boolean;
  onPhase: (phase: VoicePhase) => void;
  /** Sends it; true once the send was taken. */
  onSend: (file: VoiceFile) => boolean;
  /** Done with it, sent or not, with anything to tell the person. */
  onClose: (note?: string) => void;
}) {
  const platform = usePlatform();
  const [phase, setPhase] = useState<VoicePhase>("starting");
  const [take, setTake] = useState<VoiceTake | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const recording = useRef<VoiceRecording | null>(null);
  const sendButton = useRef<HTMLButtonElement>(null);

  const changePhase = useEffectEvent((next: VoicePhase) => {
    setPhase(next);
    onPhase(next);
  });
  const close = useEffectEvent((note?: string) => onClose(note));
  const finished = useEffectEvent((done: VoiceTake) => {
    if (hold && done.voice.durationMs < SHORTEST_HOLD_MS)
      return close("Hold the microphone button while you talk, then let go to stop.");
    setTake(done);
    changePhase("review");
  });

  useEffect(() => {
    let alive = true;
    let started: VoiceRecording | null = null;
    void (async () => {
      const preferences = callPreferencesOf(platform);
      while (!preferences.getState().loaded) {
        await new Promise<void>((resolve) => {
          const unsubscribe = preferences.subscribe(() => {
            unsubscribe();
            resolve();
          });
        });
      }
      if (!alive) return;
      started = await startVoiceRecording(
        microphoneOf(preferences.getState().devices),
        { noiseFilter, systemMicrophone: systemMicrophoneOpener(platform) },
        {
          onSample: (level) => {
            if (!alive) return;
            setLevels((now) => [...now.slice(1 - METER_BARS), level]);
            setElapsed(recording.current?.elapsedMs() ?? 0);
          },
        },
      );
      if (!alive) return started.cancel();
      recording.current = started;
      changePhase("recording");
      const done = await started.done;
      if (alive && done) finished(done);
    })().catch((err: unknown) => {
      if (alive) close(recordingFailure(err));
    });
    return () => {
      alive = false;
      started?.cancel();
    };
  }, [platform]);

  // Asked to stop before the microphone was open, it stops as soon as it is.
  useEffect(() => {
    if (stop && phase === "recording") recording.current?.stop();
  }, [stop, phase]);

  useEffect(() => {
    if (phase === "review" && !hold) sendButton.current?.focus();
  }, [phase, hold]);

  const url = useMemo(() => (take ? URL.createObjectURL(take.blob) : null), [take]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  function send() {
    if (!take) return;
    const file = voiceFile(take.blob, voiceFileName(new Date(), take.format), take.voice);
    if (onSend(file)) onClose();
  }

  const status =
    phase === "starting"
      ? "Starting your microphone…"
      : phase === "recording"
        ? hold
          ? "Recording. Let go to stop, or slide away to cancel."
          : "Recording. Press the microphone button again to stop."
        : take?.ended === "limit"
          ? "Recording stopped at 5 minutes. Send it or discard it."
          : take?.ended === "lost"
            ? "Your microphone stopped, so the recording ended there. Send it or discard it."
            : "Recorded. Listen, then send it or discard it.";

  return (
    <div
      role="region"
      aria-label="Voice message"
      className="flex flex-wrap items-center gap-2 border-b border-edge px-3 py-2.5"
    >
      {phase !== "review" ? (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <span
              aria-hidden="true"
              className={`size-2.5 shrink-0 rounded-full ${phase === "recording" ? "animate-pulse bg-alert" : "bg-ink-faint"}`}
            />
            <span role="timer" className="shrink-0 font-mono text-sm tabular-nums">
              {clock(elapsed / 1000)}
              <span className="text-ink-faint"> / {clock(VOICE_MAX_MS / 1000)}</span>
            </span>
            <span
              aria-hidden="true"
              data-testid="voice-level"
              className="flex h-6 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden"
            >
              {Array.from({ length: METER_BARS }, (_, i) => {
                const level = levels[i - (METER_BARS - levels.length)] ?? 0;
                return (
                  <span
                    key={i}
                    className="w-[3px] shrink-0 rounded-full bg-copper"
                    style={{ height: `${Math.max(12, Math.min(100, level * 140))}%` }}
                  />
                );
              })}
            </span>
          </span>
          <Button
            type="button"
            variant="quiet"
            aria-label="Discard voice message"
            className="h-8 px-2.5"
            onClick={() => onClose()}
          >
            Discard
          </Button>
        </>
      ) : (
        <>
          <span className="flex min-w-0 flex-[1_1_240px]">
            {take && url && (
              <AudioPlayer
                name="Recording"
                voice={take.voice}
                source={{ url, error: null, want: () => {}, retry: () => {} }}
              />
            )}
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <Button
              type="button"
              variant="quiet"
              aria-label="Discard voice message"
              className="h-8 px-2.5"
              onClick={() => onClose()}
            >
              Discard
            </Button>
            <Button
              ref={sendButton}
              type="button"
              variant="primary"
              aria-label="Send voice message"
              className="h-8 px-3"
              onClick={send}
            >
              Send
            </Button>
          </span>
        </>
      )}
      <p role="status" className="basis-full text-xs text-ink-dim">
        {status}
      </p>
    </div>
  );
}

/** Why recording did not start, in words to act on. */
export function recordingFailure(err: unknown): string {
  const name = typeof err === "object" && err !== null && "name" in err ? String(err.name) : "";
  const secure = (globalThis as { isSecureContext?: boolean }).isSecureContext !== false;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Recording needs your microphone, and access to it is blocked. Allow it in your browser or system settings, then try again.";
  if (name === "NotSupportedError" && secure) return "This browser cannot record voice messages.";
  return captureFailure("microphone", err) ?? "Your microphone could not start. Try again.";
}
