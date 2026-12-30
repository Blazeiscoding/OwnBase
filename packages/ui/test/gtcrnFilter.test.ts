import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * How the strong noise filter is tried before a microphone goes through it.
 * The model itself runs in tests/e2e/web/calls.spec.ts; here Web Audio is a
 * graph that only knows which node leads to which.
 */
const filter = vi.hoisted(() => ({
  /** Whether the filter's worklet loaded its model: until then it gives out silence. */
  works: true,
  /** Whether the microphone gives any sound. */
  speaking: true,
}));

class FakeNode {
  readonly inputs = new Set<FakeNode>();
  readonly outputs = new Set<FakeNode>();
  connect(to: FakeNode) {
    this.outputs.add(to);
    to.inputs.add(this);
    return to;
  }
  disconnect(from?: FakeNode) {
    for (const node of from ? [from] : [...this.outputs]) {
      this.outputs.delete(node);
      node.inputs.delete(this);
    }
  }
  sounds(): boolean {
    return [...this.inputs].some((node) => node.sounds());
  }
}

class FakeMicrophone extends FakeNode {
  override sounds() {
    return filter.speaking;
  }
}

class FakeTrial extends FakeNode {
  buffer: { samples: Float32Array } | null = null;
  loop = false;
  playing = false;
  start() {
    this.playing = true;
  }
  stop() {
    this.playing = false;
  }
  override sounds() {
    return this.playing && !!this.buffer?.samples.some((sample) => sample !== 0);
  }
}

class FakeWorklet extends FakeNode {
  destroy = vi.fn();
  override sounds() {
    return filter.works && super.sounds();
  }
}

class FakeAnalyser extends FakeNode {
  fftSize = 8;
  getFloatTimeDomainData(samples: Float32Array) {
    samples.fill(this.sounds() ? 0.1 : 0);
  }
}

class FakeOutput extends FakeNode {
  channelCount = 2;
  stream = { getTracks: () => [] };
}

class FakeAudioContext {
  static last: FakeAudioContext;
  state = "running";
  sampleRate = 48_000;
  audioWorklet = { addModule: async () => {} };
  close = vi.fn(async () => {});
  microphone = new FakeMicrophone();
  trial = new FakeTrial();
  worklet = new FakeWorklet();
  output = new FakeOutput();
  constructor() {
    FakeAudioContext.last = this;
  }
  createMediaStreamSource = () => this.microphone;
  createMediaStreamDestination = () => this.output;
  createAnalyser = () => new FakeAnalyser();
  createBufferSource = () => this.trial;
  createBuffer(_channels: number, length: number) {
    const samples = new Float32Array(length);
    return { samples, getChannelData: () => samples };
  }
}

vi.mock("@sapphi-red/web-noise-suppressor", () => ({
  // `new` on a function that returns an object gives that object.
  GtcrnWorkletNode: function (context: FakeAudioContext) {
    return context.worklet;
  },
}));
vi.mock("@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url", () => ({ default: "worklet.js" }));
vi.mock("@sapphi-red/web-noise-suppressor/gtcrn.wasm?inline", () => ({
  // The smallest WebAssembly there is: its first eight bytes and nothing else.
  default: "data:application/wasm;base64,AGFzbQEAAAA=",
}));

const { filterMicrophone } = await import("../src/lib/gtcrnFilter.js");

/** Starts the filter, and says how it went and after how long. */
async function start() {
  const began = Date.now();
  const result = { outcome: "waiting", after: 0 };
  void filterMicrophone({} as MediaStream).then(
    () => Object.assign(result, { outcome: "filtering", after: Date.now() - began }),
    (err: Error) => Object.assign(result, { outcome: err.message, after: Date.now() - began }),
  );
  // The model compiles in real time, off the faked clock: the trial begins after that.
  while (!FakeAudioContext.last?.trial.playing) await new Promise((done) => setTimeout(done));
  await new Promise((done) => setTimeout(done));
  return { result, context: FakeAudioContext.last };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("AudioWorkletNode", class {});
  Object.assign(filter, { works: true, speaking: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeAudioContext.last = undefined as unknown as FakeAudioContext;
});

describe("trying the strong noise filter before a microphone goes through it", () => {
  it("does not wait for a silent microphone, and then sends that microphone alone", async () => {
    filter.speaking = false;
    const { result, context } = await start();
    await vi.advanceTimersByTimeAsync(50);
    expect(result).toEqual({ outcome: "filtering", after: 50 });
    // The sound it was tried with is gone, and so is what listened to it.
    expect([...context.worklet.inputs]).toEqual([context.microphone]);
    expect([...context.worklet.outputs]).toEqual([context.output]);
    expect([...context.output.inputs]).toEqual([context.worklet]);
    expect(context.trial.playing).toBe(false);
  });

  it("keeps the microphone out until the filter works", async () => {
    filter.works = false;
    const { result, context } = await start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(result.outcome).toBe("waiting");
    expect(context.microphone.outputs.size).toBe(0);
    filter.works = true;
    await vi.advanceTimersByTimeAsync(50);
    expect(result.outcome).toBe("filtering");
    expect([...context.microphone.outputs]).toEqual([context.worklet]);
  });

  it.each([true, false])(
    "gives up on a filter that gives out only silence (someone speaking: %s)",
    async (speaking) => {
      Object.assign(filter, { works: false, speaking });
      const { result, context } = await start();
      await vi.advanceTimersByTimeAsync(5000);
      expect(result).toEqual({
        outcome: "the filter was given sound but gave out only silence",
        after: 1500,
      });
      expect(context.microphone.outputs.size).toBe(0);
      expect(context.close).toHaveBeenCalled();
    },
  );

  it("gives up after 3 s in a tab that may check only once a second", async () => {
    filter.works = false;
    const { result } = await start();
    for (let second = 0; second < 3; second++) {
      vi.setSystemTime(Date.now() + 950);
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(result.outcome).toMatch(/only silence/);
  });
});
