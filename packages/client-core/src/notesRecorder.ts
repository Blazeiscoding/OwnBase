import { AI_NOTES_CHUNK_MAX_BYTES, AI_NOTES_CHUNK_MS } from "@ownbase/protocol";

/** How often the recorder looks at whether the voice is going out. */
const TICK_MS = 1000;
/** A piece smaller than this holds no speech worth writing down. */
const SMALLEST_PIECE = 2000;
/** Enough for speech to be written down, small enough for a 30-second piece. */
const BITS_PER_SECOND = 32_000;

export interface NotesRecorderDeps {
  /** This person's own microphone while it sends, or null while muted or gone. */
  voice: () => MediaStreamTrack | null;
  /** Sends a finished piece; false when the server will take no more. */
  upload: (piece: {
    audio: Blob;
    mime: "audio/webm" | "audio/ogg";
    startedAt: number;
  }) => Promise<boolean>;
  /** The server took no more: the notes ended, or this person is no longer in them. */
  refused?: () => void;
  chunkMs?: number;
}

/**
 * Records this person's own microphone for call notes (K30b), and nothing
 * else: a MediaRecorder on the microphone's track, never another person's,
 * and never added to a connection. It records only while the voice goes
 * out, so nothing said while muted is taken, and sends a piece every 30
 * seconds, each a whole file the server can write down on its own.
 */
export class NotesRecorder {
  private recorder: MediaRecorder | null = null;
  private track: MediaStreamTrack | null = null;
  private startedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(private readonly deps: NotesRecorderDeps) {}

  static supported(): boolean {
    return typeof MediaRecorder !== "undefined";
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  /** Sends what was recorded so far, and records no more. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.finishPiece();
  }

  private tick(): void {
    if (this.stopped) return;
    const track = this.deps.voice();
    const live = track && track.readyState === "live" ? track : null;
    const old = Date.now() - this.startedAt >= (this.deps.chunkMs ?? AI_NOTES_CHUNK_MS);
    if (live !== this.track || (this.recorder && old)) this.finishPiece();
    if (live && !this.recorder) this.begin(live);
  }

  private begin(track: MediaStreamTrack): void {
    const webm = MediaRecorder.isTypeSupported?.("audio/webm;codecs=opus") ?? true;
    const mime = webm ? "audio/webm" : "audio/ogg";
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(new MediaStream([track]), {
        mimeType: `${mime};codecs=opus`,
        audioBitsPerSecond: BITS_PER_SECOND,
      });
    } catch {
      return;
    }
    const parts: Blob[] = [];
    const startedAt = Date.now();
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) parts.push(event.data);
    };
    recorder.onstop = () => {
      const audio = new Blob(parts, { type: mime });
      if (audio.size < SMALLEST_PIECE || audio.size > AI_NOTES_CHUNK_MAX_BYTES) return;
      void this.deps.upload({ audio, mime, startedAt }).then((more) => {
        if (more || this.stopped) return;
        this.stop();
        this.deps.refused?.();
      });
    };
    recorder.start();
    this.recorder = recorder;
    this.track = track;
    this.startedAt = startedAt;
  }

  private finishPiece(): void {
    const recorder = this.recorder;
    this.recorder = null;
    this.track = null;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }
}

/** A recorded piece as the upload's base64. */
export async function base64Of(audio: Blob): Promise<string> {
  const bytes = new Uint8Array(await audio.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
