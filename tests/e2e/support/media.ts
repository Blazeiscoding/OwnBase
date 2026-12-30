import { type Browser, type Page } from "@playwright/test";

/**
 * Saves that this browser was already asked which microphone and camera to
 * use: Chromium's fake devices are two microphones, so a first huddle would
 * otherwise ask before joining.
 */
export async function skipDeviceCheck(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "ownbase:call-preferences",
      JSON.stringify({ joinMuted: false, devicesChecked: true }),
    );
  });
}

/**
 * A browser context with a microphone and a camera a call can use, in each
 * engine. Chromium's come from its launch flags (the chromium project) and
 * Firefox's from the preferences in its project. Playwright's WebKit has mock
 * devices of its own behind the same permissions as Chromium's. On Windows
 * it is built without WebRTC, and the call scenarios skip there.
 */
export function mediaContext(browser: Browser, browserName: string) {
  return browser.newContext(
    browserName === "firefox" ? {} : { permissions: ["microphone", "camera"] },
  );
}

/**
 * Whether a script can make touches to send. Desktop WebKit, which is what
 * Playwright runs, has touch events but no Touch constructor; Safari on an
 * iPhone makes real ones, so what a test cannot send there is left untried.
 */
export function makesTouches(page: Page) {
  return page.evaluate(() => {
    try {
      new Touch({ identifier: 1, target: document.body });
      return true;
    } catch {
      return false;
    }
  });
}

/** Collects each RTCPeerConnection the page makes, as `window.peers`. */
export async function trackPeers(page: Page) {
  await page.addInitScript(() => {
    const Original = window.RTCPeerConnection;
    if (!Original) return;
    (window as any).peers = [];
    window.RTCPeerConnection = class extends Original {
      constructor(config?: RTCConfiguration) {
        super(config);
        (window as any).peers.push(this);
      }
    };
  });
}

/**
 * Gives the page a made-up microphone that sends complete silence, as one
 * switched off at the headset may, until `window.speak()`. What follows
 * resembles a voice, which strong noise suppression lets through; it takes
 * out the tone of the browsers' own fake devices.
 *
 * `window.microphones` has each time it was opened: whether the browser's own
 * suppression was asked for, and how long until the page asked to join.
 */
export async function silentMicrophone(page: Page) {
  await page.addInitScript(() => {
    const w = window as any;
    const opened: { browserSuppression: boolean; at: number; joinedAfter?: number }[] = [];
    w.microphones = opened;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      const first = opened[0];
      if (first && typeof data === "string" && data.includes("huddle.join"))
        first.joinedAfter ??= performance.now() - first.at;
      send.call(this, data);
    };
    const voices: GainNode[] = [];
    w.speak = () => voices.forEach((voice) => (voice.gain.value = 1));
    navigator.mediaDevices.getUserMedia = async (asked) => {
      const context = new AudioContext();
      await context.resume();
      // Two seconds of short, uneven syllables: harmonics of a low note,
      // strongest where a vowel's are.
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (const [from, to, pitch] of [
        [0.05, 0.25, 120],
        [0.35, 0.65, 140],
        [0.8, 0.95, 110],
        [1.1, 1.5, 130],
        [1.65, 1.9, 125],
      ] as const)
        for (let i = Math.floor(from * context.sampleRate); i < to * context.sampleRate; i++) {
          const t = i / context.sampleRate;
          let sum = 0;
          for (let hz = pitch; hz < 3000; hz += pitch)
            sum +=
              Math.sin(2 * Math.PI * hz * t) *
              (0.1 + Math.exp(-(((hz - 600) / 200) ** 2)) + Math.exp(-(((hz - 1400) / 250) ** 2)));
          samples[i] = 0.1 * sum * Math.sin((Math.PI * (t - from)) / (to - from));
        }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const voice = context.createGain();
      voice.gain.value = 0;
      const microphone = context.createMediaStreamDestination();
      source.connect(voice).connect(microphone);
      source.start();
      voices.push(voice);
      const audio = asked?.audio as MediaTrackConstraints;
      opened.push({ browserSuppression: audio.noiseSuppression === true, at: performance.now() });
      return microphone.stream;
    };
  });
}
