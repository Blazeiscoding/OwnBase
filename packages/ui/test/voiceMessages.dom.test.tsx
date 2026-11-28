import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { render } from "./render.js";
import { WorkspaceClient, voiceOf } from "@ownbase/client-core";
import { VOICE_MAX_MS, type Channel, type FileMeta, type User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { Composer } from "../src/components/Composer.js";
import { AudioPlayer, type AudioSource } from "../src/components/AudioPlayer.js";
import { MessageAttachments } from "../src/components/Attachments.js";
import type { Platform } from "../src/platform.js";

/**
 * Voice messages (K20): recorded with the composer's microphone button,
 * reviewed, sent or discarded, and played in a compact player.
 */

class FakeRecorder extends EventTarget {
  static made: FakeRecorder[] = [];
  static isTypeSupported = (type: string) => type.startsWith("audio/webm");
  state: "inactive" | "recording" = "inactive";
  constructor(
    readonly stream: MediaStream,
    readonly options: MediaRecorderOptions,
  ) {
    super();
    FakeRecorder.made.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    const data = new Event("dataavailable") as Event & { data: Blob };
    data.data = new Blob(["opus"], { type: "audio/webm" });
    this.dispatchEvent(data);
    queueMicrotask(() => this.dispatchEvent(new Event("stop")));
  }
}

class FakeTrack extends EventTarget {
  stopped = false;
  label = "Fake microphone";
  stop() {
    this.stopped = true;
  }
}

let tracks: FakeTrack[];
let asked: MediaStreamConstraints[];
let refuse: DOMException | null;

const general: Channel = {
  id: "C_GENERAL",
  type: "public",
  name: "general",
  topic: "",
  description: "",
  creatorId: "U_SAM",
  archived: false,
  createdAt: 0,
};

const platform: Platform = {
  kind: "web",
  storage: {
    get: async <T,>(key: string) =>
      (key === "call-preferences"
        ? { joinMuted: true, microphoneId: "mic-2", noiseFilter: false }
        : null) as T,
    set: async () => {},
  },
  notify: () => {},
};

async function composer() {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const self: User = {
    id: "U_SAM",
    handle: "sam",
    displayName: "Sam Rivera",
    role: "member",
    canInvite: true,
    statusText: "",
    statusEmoji: "",
    isBot: false,
    deactivated: false,
    dndUntil: null,
    createdAt: 0,
  };
  client.store.setState({
    self,
    users: { U_SAM: self },
    channels: { [general.id]: general },
    status: "online",
  });
  const send = vi
    .spyOn(client, "send")
    .mockReturnValue({ kind: "queued", nonce: "n1", kept: null } as never);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <Composer channelId={general.id} placeholder="Message #general" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  // The button is fetched as the workspace opens.
  if ("MediaRecorder" in globalThis)
    await screen.findByRole("button", { name: "Record a voice message" });
  return { client, send };
}

/** Moves the recorder's clock on, its sampling included. */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  // Only the recorder's clock: the rest of the page keeps real timeouts.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  FakeRecorder.made = [];
  tracks = [];
  asked = [];
  refuse = null;
  (globalThis as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async (constraints: MediaStreamConstraints) => {
        asked.push(constraints);
        if (refuse) throw refuse;
        const track = new FakeTrack();
        tracks.push(track);
        return { getAudioTracks: () => [track], getTracks: () => [track] };
      },
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (
    this: HTMLMediaElement,
  ) {
    this.dispatchEvent(new Event("play"));
  });
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    this.dispatchEvent(new Event("pause"));
  });
  URL.createObjectURL ??= () => "blob:recording";
  URL.revokeObjectURL ??= () => {};
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
});

const mic = (name: string | RegExp = "Record a voice message") =>
  screen.getByRole("button", { name });

describe("recording a voice message", () => {
  it("records from the chosen microphone on a click, stops on the next, and sends what it heard", async () => {
    const { send } = await composer();
    fireEvent.click(mic());
    const region = await screen.findByRole("region", { name: "Voice message" });
    await within(region).findByText("Recording. Press the microphone button again to stop.");
    expect(asked[0]!.audio).toMatchObject({ deviceId: { exact: "mic-2" } });
    expect(FakeRecorder.made[0]!.options.mimeType).toBe("audio/webm;codecs=opus");
    await wait(20_000);
    expect(within(region).getByRole("timer")).toHaveTextContent("0:20");

    fireEvent.click(mic("Stop recording"));
    const sendButton = await within(region).findByRole("button", { name: "Send voice message" });
    expect(sendButton).toHaveFocus();
    expect(within(region).getByRole("button", { name: "Play voice message" })).toBeInTheDocument();
    expect(within(region).getByRole("group", { name: "Voice message, 20 seconds" })).toBeVisible();
    expect(tracks[0]!.stopped).toBe(true);
    expect(mic()).toBeDisabled();

    fireEvent.click(sendButton);
    expect(send).toHaveBeenCalledTimes(1);
    const [channelId, text, opts] = send.mock.calls[0]!;
    expect([channelId, text]).toEqual([general.id, ""]);
    const file = opts!.files![0]!;
    expect(file.type).toBe("audio/webm");
    expect(file.name).toMatch(/^Voice message \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.webm$/);
    expect(voiceOf(file)).toMatchObject({ durationMs: 20_000 });
    expect(voiceOf(file)!.waveform).toHaveLength(64);
    expect(screen.queryByRole("region", { name: "Voice message" })).toBeNull();
    expect(mic()).toBeEnabled();
  });

  it("throws the recording away on Discard, sending nothing", async () => {
    const { send } = await composer();
    fireEvent.click(mic());
    const region = await screen.findByRole("region", { name: "Voice message" });
    await within(region).findByText(/^Recording\./);
    await wait(3000);
    fireEvent.click(within(region).getByRole("button", { name: "Discard voice message" }));
    expect(screen.queryByRole("region", { name: "Voice message" })).toBeNull();
    await wait(0);
    expect(tracks[0]!.stopped).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("stops by itself at five minutes, and says so", async () => {
    await composer();
    fireEvent.click(mic());
    const region = await screen.findByRole("region", { name: "Voice message" });
    await within(region).findByText(/^Recording\./);
    await wait(VOICE_MAX_MS + 500);
    expect(
      await within(region).findByText("Recording stopped at 5 minutes. Send it or discard it."),
    ).toBeInTheDocument();
    expect(within(region).getByRole("group", { name: "Voice message, 5 minutes 0 seconds" }));
  });

  it("records on a touchscreen while held, and stops when let go", async () => {
    await composer();
    const button = mic();
    fireEvent.pointerDown(button, { pointerType: "touch", pointerId: 1, clientX: 10, clientY: 10 });
    const region = await screen.findByRole("region", { name: "Voice message" });
    await within(region).findByText("Recording. Let go to stop, or slide away to cancel.");
    await wait(4000);
    fireEvent.pointerUp(button, { pointerType: "touch", pointerId: 1 });
    // The click that follows a touch does not start another.
    fireEvent.click(button);
    expect(
      await within(region).findByRole("button", { name: "Send voice message" }),
    ).toBeInTheDocument();
    expect(FakeRecorder.made).toHaveLength(1);
  });

  it("throws it away when the held finger slides off", async () => {
    const { send } = await composer();
    const button = mic();
    fireEvent.pointerDown(button, { pointerType: "touch", pointerId: 1, clientX: 10, clientY: 10 });
    await screen.findByText(/^Recording\./);
    fireEvent.pointerMove(button, {
      pointerType: "touch",
      pointerId: 1,
      clientX: 10,
      clientY: -90,
    });
    expect(screen.queryByRole("region", { name: "Voice message" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Recording discarded.");
    fireEvent.pointerUp(button, { pointerType: "touch", pointerId: 1 });
    await wait(0);
    expect(tracks[0]!.stopped).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it("says how to record when a touch was only a tap", async () => {
    await composer();
    const button = mic();
    fireEvent.pointerDown(button, { pointerType: "touch", pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(button, { pointerType: "touch", pointerId: 1 });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Hold the microphone button while you talk, then let go to stop.",
    );
    expect(screen.queryByRole("region", { name: "Voice message" })).toBeNull();
  });

  it("says what to do when the microphone is blocked", async () => {
    refuse = new DOMException("Permission denied", "NotAllowedError");
    await composer();
    fireEvent.click(mic());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Recording needs your microphone, and access to it is blocked. Allow it in your browser or system settings, then try again.",
    );
    expect(mic()).toBeEnabled();
  });

  it("offers no microphone where the browser cannot record", async () => {
    delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
    await composer();
    expect(screen.queryByRole("button", { name: "Record a voice message" })).toBeNull();
  });

  it("keeps a recording that slowmode holds, as it keeps a typed message (K24)", async () => {
    const { client, send } = await composer();
    client.store.setState((s) => ({
      // Made by someone else, so Sam does not manage it and slowmode holds him.
      channels: { [general.id]: { ...general, creatorId: "U_MAYA", slowmodeSeconds: 30 } },
      memberships: { [general.id]: 0 },
      clockSkewMs: 0,
      pending: [
        {
          nonce: "N_FIRST",
          channelId: general.id,
          threadRootId: null,
          broadcast: false,
          text: "first",
          userId: s.self!.id,
          createdAt: Date.now() - 12_000,
          failed: false,
          failureReason: null,
          attachments: [],
          uploadProgress: null,
        },
      ],
    }));
    await screen.findByText("You can send again in 18 s.");
    fireEvent.click(mic());
    const region = await screen.findByRole("region", { name: "Voice message" });
    await within(region).findByText(/^Recording\./);
    await wait(3000);
    fireEvent.click(mic("Stop recording"));
    fireEvent.click(await within(region).findByRole("button", { name: "Send voice message" }));
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Voice message" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/You can send again in 1\d s\./);
  });
});

const voice = {
  durationMs: 20_000,
  waveform: Array.from({ length: 64 }, (_, i) => (i * 3) % 100),
};

function source(
  url: string | null = "blob:voice",
): AudioSource & { want: ReturnType<typeof vi.fn<() => void>> } {
  return { url, error: null, retry: () => {}, want: vi.fn<() => void>() };
}

describe("the voice message player", () => {
  it("is named for screen readers and plays, scrubs and changes speed by keyboard", async () => {
    render(<AudioPlayer name="Voice.webm" voice={voice} source={source()} />);
    const group = screen.getByRole("group", { name: "Voice message, 20 seconds" });
    const play = within(group).getByRole("button", { name: "Play voice message" });
    const slider = within(group).getByRole("slider", { name: "Position in voice message" });
    expect(slider).toHaveAttribute("aria-valuemax", "20");
    expect(slider).toHaveAttribute("aria-valuetext", "0 seconds of 20 seconds");
    expect(screen.getByTestId("audio-time")).toHaveTextContent("0:20");

    fireEvent.click(play);
    expect(
      await within(group).findByRole("button", { name: "Pause voice message" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuenow", "5");
    expect(slider).toHaveAttribute("aria-valuetext", "5 seconds of 20 seconds");
    fireEvent.keyDown(slider, { key: "End" });
    expect(slider).toHaveAttribute("aria-valuenow", "20");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuenow", "0");

    const audio = document.querySelector("audio")!;
    const speed = within(group).getByRole("button", { name: "Speed 1×" });
    fireEvent.click(speed);
    expect(speed).toHaveAccessibleName("Speed 1.5×");
    expect(audio.playbackRate).toBe(1.5);
    fireEvent.click(speed);
    expect(audio.playbackRate).toBe(2);
    fireEvent.click(speed);
    expect(speed).toHaveAccessibleName("Speed 1×");
    expect(audio.playbackRate).toBe(1);
  });

  it("draws the waveform it was sent, filling as it plays", () => {
    render(<AudioPlayer name="Voice.webm" voice={voice} source={source()} />);
    const slider = screen.getByRole("slider");
    const bars = slider.querySelectorAll("span > span");
    expect(bars).toHaveLength(64);
    expect(slider.querySelectorAll("[data-played]")).toHaveLength(0);
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    // Ten seconds of twenty: the first half.
    expect(slider.querySelectorAll("[data-played]")).toHaveLength(32);
  });

  it("fetches the sound only when Play is pressed", () => {
    const fetchable = source(null);
    render(<AudioPlayer name="Voice.webm" voice={voice} source={fetchable} />);
    expect(fetchable.want).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play voice message" }));
    expect(fetchable.want).toHaveBeenCalledTimes(1);
  });

  it("plays one at a time: starting another pauses the first", async () => {
    render(
      <>
        <AudioPlayer name="First.webm" voice={voice} source={source("blob:first")} />
        <AudioPlayer name="Second.mp3" source={source("blob:second")} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Play voice message" }));
    await screen.findByRole("button", { name: "Pause voice message" });
    fireEvent.click(screen.getByRole("button", { name: "Play Second.mp3" }));
    await screen.findByRole("button", { name: "Pause Second.mp3" });
    expect(screen.getByRole("button", { name: "Play voice message" })).toBeInTheDocument();
  });

  it("plays sound files in messages, a voice message with its waveform, and keeps a download", async () => {
    const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
    const files: FileMeta[] = [
      {
        id: "F1",
        name: "Voice message.webm",
        mime: "audio/webm",
        size: 2048,
        width: null,
        height: null,
        voice,
      },
      { id: "F2", name: "song.mp3", mime: "audio/mpeg", size: 4096, width: null, height: null },
    ];
    render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <MessageAttachments files={files} onOpenImage={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const voiceGroup = await screen.findByRole("group", { name: "Voice message, 20 seconds" });
    expect(
      within(voiceGroup).getAllByRole("slider")[0]!.querySelectorAll("span > span"),
    ).toHaveLength(64);
    expect(
      within(voiceGroup).getByRole("button", { name: "Download Voice message.webm" }),
    ).toBeInTheDocument();
    const song = screen.getByRole("group", { name: "Sound file song.mp3" });
    expect(within(song).getByRole("button", { name: "Play song.mp3" })).toBeInTheDocument();
    expect(within(song).getByRole("button", { name: "Download song.mp3" })).toBeInTheDocument();
  });
});
