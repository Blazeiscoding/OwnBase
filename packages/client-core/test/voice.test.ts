import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VOICE_MAX_MS, VOICE_WAVEFORM_POINTS } from "@ownbase/protocol";
import { Api } from "../src/api.js";
import {
  VOICE_FORMATS,
  startVoiceRecording,
  voiceFile,
  voiceFileName,
  voiceFormat,
  voiceOf,
  waveformOf,
} from "../src/voice.js";

/** What each engine's recorder says it can make, as of late 2026. */
const ENGINES: Record<string, string[]> = {
  chromium: ["audio/webm", "audio/webm;codecs=opus", "audio/mp4", "audio/mp4;codecs=mp4a.40.2"],
  firefox: ["audio/webm", "audio/webm;codecs=opus", "audio/ogg", "audio/ogg;codecs=opus"],
  // Safari before 18.4 records only MP4, and says nothing of WebM.
  webkit: ["audio/mp4", "audio/mp4;codecs=mp4a.40.2"],
  // A WebKit that knows MP4 without naming its codec.
  oldWebkit: ["audio/mp4"],
};

describe("the format a voice message records in (K20)", () => {
  it("is Opus in WebM where the engine records it, else AAC in MP4", () => {
    const pick = (engine: string) =>
      voiceFormat((type) => ENGINES[engine]!.includes(type))?.recorderType;
    expect(pick("chromium")).toBe("audio/webm;codecs=opus");
    expect(pick("firefox")).toBe("audio/webm;codecs=opus");
    expect(pick("webkit")).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(pick("oldWebkit")).toBe("audio/mp4");
    expect(voiceFormat((type) => type === "audio/ogg;codecs=opus")?.fileType).toBe("audio/ogg");
  });

  it("is none where the engine records nothing it names, or has no recorder", () => {
    expect(voiceFormat(() => false)).toBeNull();
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    expect(voiceFormat()).toBeNull();
  });

  it("names its files by kind, without codecs, and with an ending that matches", () => {
    for (const format of VOICE_FORMATS) {
      expect(format.fileType).toMatch(/^audio\/[a-z0-9]+$/);
      expect(format.recorderType.startsWith(format.fileType)).toBe(true);
    }
    const webm = VOICE_FORMATS[0]!;
    expect(voiceFileName(new Date(2026, 10, 27, 9, 5, 3), webm)).toBe(
      "Voice message 2026-11-27 09.05.03.webm",
    );
  });
});

describe("a waveform", () => {
  it("is 64 points from 0 to 100, against the loudest stretch", () => {
    const levels = Array.from({ length: 400 }, (_, i) => (i < 200 ? 0.1 : 0.5));
    const waveform = waveformOf(levels);
    expect(waveform).toHaveLength(VOICE_WAVEFORM_POINTS);
    expect(waveform.slice(0, 32)).toEqual(Array.from({ length: 32 }, () => 20));
    expect(waveform.slice(32)).toEqual(Array.from({ length: 32 }, () => 100));
  });

  it("takes each stretch's loudest sample, so a short sound is not averaged away", () => {
    const levels = Array.from({ length: 640 }, () => 0.05);
    levels[5] = 0.8;
    const waveform = waveformOf(levels);
    expect(waveform[0]).toBe(100);
    expect(waveform[1]).toBe(6);
  });

  it("fills every point from a recording shorter than 64 samples", () => {
    const waveform = waveformOf([0.2, 0.4]);
    expect(waveform).toHaveLength(64);
    expect(waveform.slice(0, 32).every((v) => v === 50)).toBe(true);
    expect(waveform.slice(32).every((v) => v === 100)).toBe(true);
  });

  it("stays flat for silence, rather than blowing a hiss up to full height", () => {
    expect(waveformOf([])).toEqual(Array.from({ length: 64 }, () => 0));
    expect(waveformOf([0.001, 0.01, 0.005])).toEqual(Array.from({ length: 64 }, () => 0));
  });
});

const voice = { durationMs: 20_000, waveform: Array.from({ length: 64 }, () => 40) };

describe("uploading a voice message", () => {
  it("sends its length and waveform ahead of the file, and only for a voice file", async () => {
    const forms: FormData[] = [];
    const api = new Api("http://example.test", "token");
    const upload = vi
      .spyOn(
        (api as unknown as { http: { upload: (...args: unknown[]) => Promise<unknown> } }).http,
        "upload",
      )
      .mockImplementation(async (_endpoint, _args, form) => {
        forms.push(form as FormData);
        return { file: {} };
      });
    const recorded = voiceFile(new Blob(["abc"], { type: "audio/webm" }), "Voice.webm", voice);
    expect(recorded.type).toBe("audio/webm");
    expect(voiceOf(recorded)).toEqual(voice);
    await api.uploadFile("C1", recorded, recorded.name);
    await api.uploadFile("C1", new File(["x"], "notes.txt"), "notes.txt");
    expect(upload).toHaveBeenCalledTimes(2);
    expect([...(forms[0]! as unknown as Map<string, unknown>).keys()]).toEqual(["voice", "file"]);
    expect(JSON.parse(forms[0]!.get("voice") as string)).toEqual(voice);
    expect([...(forms[1]! as unknown as Map<string, unknown>).keys()]).toEqual(["file"]);
  });
});

/** A recorder that hands over one chunk a second, as `start(1000)` asks. */
class FakeRecorder extends EventTarget {
  static last: FakeRecorder | null = null;
  static isTypeSupported = (type: string) => ENGINES.chromium!.includes(type);
  state: "inactive" | "recording" = "inactive";
  private beat: ReturnType<typeof setInterval> | null = null;
  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {
    super();
    FakeRecorder.last = this;
  }
  start(slice: number) {
    this.state = "recording";
    this.beat = setInterval(() => this.emit(), slice);
  }
  stop() {
    if (this.state === "inactive") return;
    clearInterval(this.beat!);
    this.emit();
    this.state = "inactive";
    queueMicrotask(() => this.dispatchEvent(new Event("stop")));
  }
  private emit() {
    const event = new Event("dataavailable") as Event & { data: Blob };
    event.data = new Blob(["opus"], { type: "audio/webm" });
    this.dispatchEvent(event);
  }
}

class FakeTrack extends EventTarget {
  stopped = false;
  label = "Fake microphone";
  stop() {
    this.stopped = true;
  }
}

let track: FakeTrack;
let asked: MediaStreamConstraints[];

beforeEach(() => {
  vi.useFakeTimers();
  track = new FakeTrack();
  asked = [];
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  } as unknown as MediaStream;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: (constraints: MediaStreamConstraints) => {
          asked.push(constraints);
          return Promise.resolve(stream);
        },
      },
    },
  });
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
});

describe("recording a voice message", () => {
  it("opens the chosen microphone with the call's cleaning, and gives the take with its length", async () => {
    const recording = await startVoiceRecording(
      { deviceId: "mic-2", noiseSuppression: true, noiseFilter: false },
      {},
    );
    expect(asked[0]!.audio).toMatchObject({
      deviceId: { exact: "mic-2" },
      noiseSuppression: true,
      echoCancellation: true,
    });
    expect(FakeRecorder.last!.options.mimeType).toBe("audio/webm;codecs=opus");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(recording.elapsedMs()).toBe(20_000);
    recording.stop();
    await vi.advanceTimersByTimeAsync(0);
    const take = (await recording.done)!;
    expect(take.ended).toBe("stopped");
    expect(take.voice.durationMs).toBe(20_000);
    expect(take.voice.waveform).toHaveLength(64);
    expect(take.blob.type).toBe("audio/webm");
    expect(take.blob.size).toBe(21 * 4);
    expect(track.stopped).toBe(true);
  });

  it("stops by itself at five minutes", async () => {
    const recording = await startVoiceRecording({ noiseFilter: false }, {});
    await vi.advanceTimersByTimeAsync(VOICE_MAX_MS + 1000);
    const take = (await recording.done)!;
    expect(take.ended).toBe("limit");
    expect(take.voice.durationMs).toBe(VOICE_MAX_MS);
    expect(FakeRecorder.last!.state).toBe("inactive");
    expect(track.stopped).toBe(true);
  });

  it("throws the sound away when cancelled, and lets the microphone go", async () => {
    const recording = await startVoiceRecording({ noiseFilter: false }, {});
    await vi.advanceTimersByTimeAsync(3000);
    recording.cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(await recording.done).toBeNull();
    expect(track.stopped).toBe(true);
  });

  it("ends with what it has when the microphone goes", async () => {
    const recording = await startVoiceRecording({ noiseFilter: false }, {});
    await vi.advanceTimersByTimeAsync(4000);
    track.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(0);
    const take = (await recording.done)!;
    expect(take.ended).toBe("lost");
    expect(take.voice.durationMs).toBe(4000);
  });

  it("says it cannot where the engine records no format it knows", async () => {
    FakeRecorder.isTypeSupported = () => false;
    try {
      await expect(startVoiceRecording({}, {})).rejects.toMatchObject({
        name: "NotSupportedError",
      });
      expect(asked).toEqual([]);
    } finally {
      FakeRecorder.isTypeSupported = (type: string) => ENGINES.chromium!.includes(type);
    }
  });
});
