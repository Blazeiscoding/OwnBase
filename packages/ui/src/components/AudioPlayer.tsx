import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { FileMeta, VoiceNote } from "@ownbase/protocol";
import { useFileDownload, useFileResource } from "./Attachments.js";

/** The speeds a voice message plays at, in the order the button steps through them. */
export const PLAYBACK_RATES = [1, 1.5, 2] as const;
/** How far an arrow key moves the position. */
const STEP_S = 5;

/** The one player playing: starting another pauses it, as Discord and Slack do. */
let playing: HTMLAudioElement | null = null;

/** Seconds as the player shows them: 0:07, 1:05. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function spoken(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  const parts = [
    minutes ? `${minutes} minute${minutes === 1 ? "" : "s"}` : "",
    `${rest} second${rest === 1 ? "" : "s"}`,
  ];
  return parts.filter(Boolean).join(" ");
}

export interface AudioSource {
  /** Where the sound is, once fetched; null until then. */
  url: string | null;
  /** Asks for the sound, which is fetched only when someone wants to hear it. */
  want: () => void;
  /** Why it could not be fetched. */
  error: string | null;
  retry: () => void;
}

/**
 * A compact player for a voice message (K20), or any sound file: play or
 * pause, a waveform to scrub where the file has one, the time, the speed and,
 * for a file in a message, a download. Only one plays at a time.
 */
export function AudioPlayer({
  name,
  voice,
  source,
  file,
}: {
  name: string;
  voice?: VoiceNote;
  source: AudioSource;
  /** The file in a message, for its download; absent for a recording not yet sent. */
  file?: FileMeta;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [paused, setPaused] = useState(true);
  const [position, setPosition] = useState(0);
  const [measured, setMeasured] = useState<number | null>(null);
  const [rate, setRate] = useState<(typeof PLAYBACK_RATES)[number]>(1);
  const [unplayable, setUnplayable] = useState(false);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const playWhenReady = useRef(false);
  const scrubbing = useRef(false);
  const duration = voice ? voice.durationMs / 1000 : measured;
  const what = voice ? "voice message" : name;

  // The position moves smoothly while playing; timeupdate alone ticks four times a second.
  useEffect(() => {
    if (paused) return;
    let frame = requestAnimationFrame(function tick() {
      if (audio.current && !scrubbing.current) setPosition(audio.current.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [paused]);

  // A new source plays at the chosen speed, from where it was scrubbed to,
  // and starts if Play was pressed before it arrived.
  const arrived = useEffectEvent((element: HTMLAudioElement) => {
    element.defaultPlaybackRate = rate;
    element.playbackRate = rate;
    if (position > 0) element.currentTime = position;
    if (playWhenReady.current) {
      playWhenReady.current = false;
      void start(element);
    }
  });
  useEffect(() => {
    if (audio.current && source.url) arrived(audio.current);
  }, [source.url]);

  useEffect(
    () => () => {
      if (playing === audio.current) playing = null;
    },
    [],
  );

  async function start(element: HTMLAudioElement) {
    try {
      await element.play();
    } catch (err) {
      // Paused again before it began is no failure.
      if (!(err instanceof DOMException && err.name === "AbortError")) setUnplayable(true);
    }
  }

  function toggle() {
    const element = audio.current;
    if (!element) return;
    if (!paused) return element.pause();
    if (!source.url) {
      playWhenReady.current = true;
      source.want();
      return;
    }
    void start(element);
  }

  function seek(seconds: number) {
    const end = duration ?? 0;
    const to = Math.min(Math.max(0, seconds), end || seconds);
    setPosition(to);
    const element = audio.current;
    if (element && source.url) element.currentTime = to;
  }

  function onKeyDown(e: KeyboardEvent) {
    const end = duration ?? 0;
    const moves: Record<string, number> = {
      ArrowLeft: position - STEP_S,
      ArrowDown: position - STEP_S,
      ArrowRight: position + STEP_S,
      ArrowUp: position + STEP_S,
      PageDown: position - end / 10,
      PageUp: position + end / 10,
      Home: 0,
      End: end,
    };
    const to = moves[e.key];
    if (to === undefined) return;
    e.preventDefault();
    seek(to);
  }

  function fractionAt(e: PointerEvent<HTMLElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    return box.width > 0 ? Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) : 0;
  }

  function nextRate() {
    const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length]!;
    setRate(next);
    const element = audio.current;
    if (element) {
      element.defaultPlaybackRate = next;
      element.playbackRate = next;
    }
  }

  const played = duration ? Math.min(1, position / duration) : 0;
  const shown = paused && position === 0 ? (duration ?? 0) : position;
  const problem =
    source.error ?? (unplayable ? `This ${what} cannot play here. Download it to listen.` : null);

  return (
    <div className="min-w-0 max-w-full">
      <div
        role="group"
        aria-label={
          voice ? `Voice message, ${spoken(voice.durationMs / 1000)}` : `Sound file ${name}`
        }
        className="flex w-[320px] min-w-0 max-w-full items-center gap-2 rounded-xl border border-edge bg-raised py-1.5 pl-1.5 pr-2"
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption -- a recorded message has no caption track; transcripts are K30 */}
        <audio
          ref={audio}
          src={source.url ?? undefined}
          preload="metadata"
          onPlay={(e) => {
            if (playing && playing !== e.currentTarget) playing.pause();
            playing = e.currentTarget;
            setPaused(false);
            setUnplayable(false);
          }}
          onPause={(e) => {
            if (playing === e.currentTarget) playing = null;
            setPaused(true);
            setPosition(e.currentTarget.currentTime);
          }}
          onEnded={(e) => {
            e.currentTarget.currentTime = 0;
            setPosition(0);
          }}
          onLoadedMetadata={(e) => {
            const element = e.currentTarget;
            if (Number.isFinite(element.duration)) setMeasured(element.duration);
          }}
          onError={() => setUnplayable(true)}
        />
        <button
          type="button"
          onClick={toggle}
          aria-label={`${paused ? "Play" : "Pause"} ${what}`}
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-copper text-ground hover:bg-copper-deep"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="currentColor">
            {paused ? (
              <path d="M3.5 1.8v10.4c0 .5.6.8 1 .5l8-5.2a.6.6 0 0 0 0-1L4.5 1.3c-.4-.3-1 0-1 .5Z" />
            ) : (
              <path d="M3 1.5h2.6v11H3zM8.4 1.5H11v11H8.4z" />
            )}
          </svg>
        </button>
        <div
          role="slider"
          tabIndex={0}
          aria-label={`Position in ${what}`}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration ?? 0)}
          aria-valuenow={Math.round(position)}
          aria-valuetext={`${spoken(position)} of ${duration === null ? "unknown length" : spoken(duration)}`}
          onKeyDown={onKeyDown}
          onPointerDown={(e) => {
            if (!duration) return;
            scrubbing.current = true;
            e.currentTarget.setPointerCapture?.(e.pointerId);
            seek(fractionAt(e) * duration);
          }}
          onPointerMove={(e) => {
            if (scrubbing.current && duration) seek(fractionAt(e) * duration);
          }}
          onPointerUp={() => (scrubbing.current = false)}
          onPointerCancel={() => (scrubbing.current = false)}
          className="relative flex h-8 min-w-0 flex-1 cursor-pointer touch-none items-center rounded-md outline-offset-2"
        >
          {voice ? (
            <span className="flex h-6 w-full items-center gap-px overflow-hidden">
              {voice.waveform.map((level, i) => (
                <span
                  key={i}
                  data-played={(i + 0.5) / voice.waveform.length <= played || undefined}
                  className="min-w-0 flex-1 rounded-full bg-ink-faint/45 data-[played]:bg-copper"
                  style={{ height: `${Math.max(12, level)}%` }}
                />
              ))}
            </span>
          ) : (
            <span className="relative h-1 w-full overflow-hidden rounded-full bg-ink-faint/30">
              <span
                className="absolute inset-y-0 left-0 bg-copper"
                style={{ width: `${played * 100}%` }}
              />
            </span>
          )}
        </div>
        <span
          aria-hidden="true"
          className="shrink-0 font-mono text-[11px] tabular-nums text-ink-dim"
          data-testid="audio-time"
        >
          {clock(shown)}
        </span>
        <button
          type="button"
          onClick={nextRate}
          aria-label={`Speed ${rate}×`}
          title="Change speed"
          className="shrink-0 rounded-md px-1 py-0.5 font-mono text-[11px] font-medium text-ink-dim hover:bg-ink/[0.07] hover:text-ink"
        >
          {rate}×
        </button>
        {file && <DownloadSound file={file} onNote={setDownloadNote} />}
      </div>
      {problem && (
        <p role="alert" className="mt-1 max-w-[320px] text-sm text-alert">
          {problem}{" "}
          {source.error && (
            <button
              type="button"
              onClick={source.retry}
              className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
            >
              Retry
            </button>
          )}
        </p>
      )}
      {downloadNote && (
        <p role="status" className="mt-1 max-w-[320px] text-xs text-ink-dim">
          {downloadNote}
        </p>
      )}
    </div>
  );
}

/** A sound file in a message, fetched only once someone presses Play. */
export function SoundAttachment({ file }: { file: FileMeta }) {
  const [wanted, setWanted] = useState(false);
  const { url, error, retry } = useFileResource(file.id, wanted);
  return (
    <AudioPlayer
      name={file.name}
      voice={file.voice}
      file={file}
      source={{ url, error, retry, want: () => setWanted(true) }}
    />
  );
}

function DownloadSound({
  file,
  onNote,
}: {
  file: FileMeta;
  onNote: (note: string | null) => void;
}) {
  const { save, saving, error, handedOff } = useFileDownload(file);
  useEffect(
    () =>
      onNote(
        error ??
          (handedOff
            ? "Your browser or device took over the download. Look in its downloads or save window."
            : null),
      ),
    [error, handedOff, onNote],
  );
  return (
    <button
      type="button"
      onClick={() => void save()}
      disabled={saving}
      aria-label={`${error ? "Retry download" : "Download"} ${file.name}`}
      title={error ?? (saving ? "Downloading…" : "Download")}
      className={`flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-ink/[0.07] hover:text-ink ${error ? "text-alert" : "text-ink-faint"}`}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 4v11m-5-5 5 5 5-5M5 20h14" />
      </svg>
    </button>
  );
}
