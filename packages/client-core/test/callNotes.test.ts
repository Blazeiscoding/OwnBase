import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient } from "../src/index.js";
import { HuddleSession } from "../src/huddle.js";
import { network } from "./network.js";

/**
 * Call notes (K30b) between real clients and a real server: each client
 * records its own microphone, and only once its person chose Include me. A
 * stub stands in for the transcription server and the model, writing a piece
 * of "audio" down as the words it carries; WebRTC is left out.
 */
network();

class FakeTrack {
  enabled = true;
  readyState: "live" | "ended" = "live";
  stop = vi.fn(() => {
    this.readyState = "ended";
  });
}

/** What a piece holds: words, padded to the size of real speech. */
let saying = "";

class FakeRecorder {
  static all: FakeRecorder[] = [];
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  readonly track: FakeTrack;
  constructor(stream: { tracks: FakeTrack[] }) {
    this.track = stream.tracks[0]!;
    FakeRecorder.all.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([saying.padEnd(3000)]) });
    this.onstop?.();
  }
}

let server: WorkspaceServer;
let base: string;
let channelId: string;
let stub: Server;
let stubAddress: string;
let transcribed: string[];
let tracks: FakeTrack[];
const clients: WorkspaceClient[] = [];

beforeEach(async () => {
  FakeRecorder.all = [];
  tracks = [];
  transcribed = [];
  vi.stubGlobal("AudioContext", undefined);
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal(
    "MediaStream",
    class {
      constructor(readonly tracks: FakeTrack[]) {}
    },
  );
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => {
        const track = new FakeTrack();
        tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      }),
    },
  });
  vi.spyOn(HuddleSession.prototype, "syncParticipants").mockImplementation(() => {});
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/audio/transcriptions") {
        const words = /name="file"[^\r]*\r\nContent-Type: [^\r]*\r\n\r\n([\s\S]*?)\r\n--/
          .exec(body)?.[1]
          ?.trim();
        transcribed.push(words ?? "");
        res.end(JSON.stringify({ text: words ?? "" }));
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Notes." } }] }));
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  stubAddress = `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`;
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    rateLimits: false,
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.destroy();
  await server?.stop();
  await new Promise((resolve) => stub.close(resolve));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function person(handle: string) {
  const account = await new Api(base).call(endpoints.register, {
    body: {
      handle,
      displayName: handle,
      password: "password123",
    },
  });
  const client = new WorkspaceClient(base, account.token);
  clients.push(client);
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  channelId = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
  return { client, id: account.user.id, token: account.token };
}

/** Joins the call and hands back the microphone tracks it opened. */
async function join(client: WorkspaceClient) {
  const from = tracks.length;
  await client.calls.joinHuddle(channelId);
  return () => tracks.slice(from);
}

const recording = () => FakeRecorder.all.filter((r) => r.state === "recording");

describe("call notes on each device", () => {
  it("record only the person's own microphone, only after Include me, and stop with the notes", async () => {
    const olive = await person("olive");
    const sam = await person("sam");
    const on = await fetch(`${base}/api/admin/workspace/ai`, {
      method: "PUT",
      headers: { authorization: `Bearer ${olive.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        address: stubAddress,
        model: "tiny",
        summaries: true,
        translation: true,
        transcriptionAddress: stubAddress,
        transcriptionModel: "whisper-tiny",
      }),
    });
    expect(on.status).toBe(200);
    await expect.poll(() => sam.client.state.ai?.notes).toBe(true);
    // Taken before Sam joins, so it holds only the tracks Olive opened.
    const oliveMics = (await join(olive.client))();
    const samMics = await join(sam.client);

    olive.client.calls.setNotes(true);
    await expect.poll(() => sam.client.state.huddleNotes[channelId]?.startedBy).toBe(olive.id);
    // Nobody has chosen: nothing is recorded anywhere.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(FakeRecorder.all).toEqual([]);

    olive.client.calls.chooseNotes(false);
    sam.client.calls.chooseNotes(true);
    await expect.poll(() => recording().length).toBe(1);
    expect(samMics()).toContain(recording()[0]!.track);
    expect(oliveMics).not.toContain(recording()[0]!.track);

    // Muted, nothing is taken: the piece so far is sent, and no new one starts.
    saying = "We ship on Friday";
    sam.client.calls.toggleMic();
    await expect.poll(() => transcribed, { timeout: 5000 }).toEqual(["We ship on Friday"]);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(recording()).toEqual([]);
    sam.client.calls.toggleMic();
    await expect.poll(() => recording().length, { timeout: 3000 }).toBe(1);

    // Stopping the notes stops every recorder; the last piece still goes in.
    saying = "Then we tested";
    olive.client.calls.setNotes(false);
    await expect.poll(() => recording()).toEqual([]);
    await expect
      .poll(() => transcribed, { timeout: 5000 })
      .toEqual(["We ship on Friday", "Then we tested"]);
    const made = FakeRecorder.all.length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(FakeRecorder.all).toHaveLength(made);
  });
});
