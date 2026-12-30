/// <reference path="../assets.d.ts" />
import { GtcrnWorkletNode } from "@sapphi-red/web-noise-suppressor";
import workletUrl from "@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url";
import modelUrl from "@sapphi-red/web-noise-suppressor/gtcrn.wasm?inline";
import type { FilteredMicrophone } from "@ownbase/client-core";
import { AUDIO_START_MS, running } from "./audioRunning.js";

/**
 * GTCRN, a small speech-enhancement network (48k parameters), run on the
 * microphone in an AudioWorklet: it takes out typing, clatter and steady
 * hum alike, where the browser's own suppression only takes out the steady
 * kind. It costs about 0.5 ms of each 16 ms of sound and adds about 30 ms of
 * delay.
 */

/** How long the filter may be given sound and put out none before it counts as broken. */
const SILENT_OUTPUT_MS = 1500;
const POLL_MS = 50;

/**
 * The model, from the data URL it is bundled as: read without a fetch, so it
 * loads the same in the browser and from the desktop app's files, and
 * compiled here first, so a page that may not run WebAssembly says so now
 * rather than leaving the worklet silent.
 */
let model: Promise<ArrayBuffer> | null = null;
function modelBytes(): Promise<ArrayBuffer> {
  model ??= (async () => {
    const binary = atob(modelUrl.slice(modelUrl.indexOf(",") + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    await WebAssembly.compile(bytes);
    return bytes.buffer;
  })();
  // A failure is not kept: the next call tries again.
  model.catch(() => (model = null));
  return model;
}

/** Whether any sample in the analyser's latest window is not silence. */
function heard(analyser: AnalyserNode, samples: Float32Array<ArrayBuffer>): boolean {
  analyser.getFloatTimeDomainData(samples);
  return samples.some((sample) => sample !== 0);
}

/**
 * A faint hiss, about as loud as a quiet room, to try the filter with. The
 * microphone will not do for that: one that is muted may give complete
 * silence, which says nothing about the filter.
 */
function hiss(context: AudioContext): AudioBufferSourceNode {
  const buffer = context.createBuffer(1, context.sampleRate / 2, context.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - 0.5) * 0.002;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  return source;
}

/**
 * Resolves once the filter, which is being given sound, puts some out. The
 * worklet loads its model on its own and says nothing if that fails, only
 * writing silence, so silence for a while means it is broken. Checks are
 * counted rather than time alone, so a page too busy to check does not
 * reject a filter it never listened to, but no longer than the audio itself
 * may take to start.
 */
function started(output: AnalyserNode): Promise<void> {
  const samples = new Float32Array(new ArrayBuffer(output.fftSize * 4));
  return new Promise((resolve, reject) => {
    const began = Date.now();
    let silentFor = 0;
    const timer = setInterval(() => {
      if (heard(output, samples)) {
        clearInterval(timer);
        resolve();
      } else if (
        (silentFor += POLL_MS) >= SILENT_OUTPUT_MS ||
        Date.now() - began >= AUDIO_START_MS
      ) {
        clearInterval(timer);
        reject(new Error("the filter was given sound but gave out only silence"));
      }
    }, POLL_MS);
  });
}

/** The microphone with its background noise taken out, as a call sends it. */
export async function filterMicrophone(microphone: MediaStream): Promise<FilteredMicrophone> {
  const Ctx = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (!Ctx || typeof AudioWorkletNode === "undefined")
    throw new Error("this browser cannot run the filter");
  const wasmBinary = await modelBytes();
  // The model works on 48 kHz sound; the browser converts the microphone's.
  const context = new Ctx({ sampleRate: 48_000, latencyHint: "interactive" });
  try {
    await context.audioWorklet.addModule(workletUrl);
    const source = context.createMediaStreamSource(microphone);
    const node = new GtcrnWorkletNode(context, { maxChannels: 1, wasmBinary });
    const output = context.createMediaStreamDestination();
    output.channelCount = 1;
    const listen = context.createAnalyser();
    // Tried with a sound of its own first. The microphone is connected only
    // once the filter works, in place of that sound, which nobody hears.
    const trial = hiss(context);
    trial.connect(node).connect(output);
    node.connect(listen);
    trial.start();
    await running(context);
    await started(listen);
    trial.stop();
    trial.disconnect();
    node.disconnect(listen);
    source.connect(node);
    return {
      stream: output.stream,
      stop() {
        source.disconnect();
        node.disconnect();
        node.destroy();
        output.stream.getTracks().forEach((track) => track.stop());
        void context.close().catch(() => {});
      },
    };
  } catch (err) {
    void context.close().catch(() => {});
    throw err;
  }
}
