import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoints } from "@ownbase/protocol";
import { createWorkspaceServer, type WorkspaceServer } from "@ownbase/server";
import { Api, WorkspaceClient, type SignedIn } from "../src/index.js";
import { HuddleSession } from "../src/huddle.js";
import { network } from "./network.js";
import { spyOnEndpoint } from "./endpointSpy.js";

const net = network();

/**
 * A call goes on through a dropped connection to the server: the device
 * keeps its microphone and its peers, asks to go on when the socket returns,
 * and dials afresh if the server let its place go meanwhile. Joined on
 * another device, or refused on the way back, the call ends and says why.
 */
let server: WorkspaceServer;
const clients: WorkspaceClient[] = [];
const tracks: { enabled: boolean; stop: ReturnType<typeof vi.fn> }[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) client.destroy();
  await server?.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function start(options: { burst?: number } = {}) {
  tracks.length = 0;
  vi.stubGlobal("AudioContext", undefined);
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => {
        const track = { enabled: true, stop: vi.fn() };
        tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      }),
    },
  });
  // The mesh is watched at the session's edge; real WebRTC is a browser's.
  vi.spyOn(HuddleSession.prototype, "syncParticipants").mockImplementation(() => {});
  vi.spyOn(HuddleSession.prototype, "closePeers");
  server = await createWorkspaceServer({
    dataDir: ":memory:",
    host: "127.0.0.1",
    port: 0,
    mdns: false,
    logger: false,
    rateLimits: options.burst ? { ephemeral: { burst: options.burst, perMinute: 1 } } : false,
  });
  const base = `http://127.0.0.1:${server.port}`;
  const account = await new Api(base).call(endpoints.register, {
    body: {
      handle: "caller",
      displayName: "Caller",
      password: "password123",
    },
  });
  return { base, account };
}

async function open(base: string, token: string) {
  const client = new WorkspaceClient(base, token);
  clients.push(client);
  spyOnEndpoint(client.api, endpoints.rtcConfig).mockResolvedValue({ iceServers: [] });
  client.connect();
  await expect.poll(() => client.state.status).toBe("online");
  const general = Object.values(client.state.channels).find((c) => c.name === "general")!.id;
  const joins = () => net.sent(token).filter((message) => message.type === "huddle.join");
  const leaves = () => net.sent(token).filter((message) => message.type === "huddle.leave");
  return { client, general, joins, leaves };
}

/** Closes this person's sockets from the server's side, as a restarted socket or a blip does. */
function dropConnection(userId: string) {
  server.gateway.resynchronizeUser(userId);
}

/** How long the server keeps a dropped device's place in a call (its `HUDDLE_GRACE_MS`). */
const SERVER_GRACE_MS = 30_000;

/**
 * Keeps the device with `token` off the network until the server has given
 * up its place in the call, on a clock the test moves, then lets it back.
 */
async function awayPastGrace(token: string, channelId: string) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  net.keepDown(token);
  await expect
    .poll(async () => {
      await vi.advanceTimersByTimeAsync(SERVER_GRACE_MS);
      return server.huddles.participants(channelId);
    })
    .toEqual([]);
  await net.restore(token);
  net.networkBack();
}

describe("a call through a dropped connection to the server", () => {
  it("goes on, and takes back the place the server kept", async () => {
    const { base, account } = await start();
    const { client, general, joins, leaves } = await open(base, account.token);
    await client.calls.joinHuddle(general);
    const self = client.state.self!.id;
    expect(server.huddles.participants(general)).toEqual([self]);

    dropConnection(self);
    await expect.poll(() => client.state.status).toBe("reconnecting");
    // Still in the call, with the microphone on, while the socket is away.
    expect(client.state.huddle?.channelId).toBe(general);
    expect(tracks[0]!.stop).not.toHaveBeenCalled();

    await expect.poll(() => client.state.status, { timeout: 5000 }).toBe("online");
    await expect.poll(() => joins()).toHaveLength(2);
    expect(leaves()).toEqual([]);
    expect(HuddleSession.prototype.closePeers).not.toHaveBeenCalled();
    // Its peers are matched against who is there now.
    await expect
      .poll(() => vi.mocked(HuddleSession.prototype.syncParticipants).mock.calls.length)
      .toBe(2);
    expect(server.huddles.participants(general)).toEqual([self]);
    expect(client.state.huddle?.channelId).toBe(general);
    expect(client.calls.callLog().map((line) => line.text)).toContain(
      "Back in the huddle, in the place the server kept.",
    );
  });

  it("goes on when a slow answer was taken for a lost connection", async () => {
    const { base, account } = await start();
    const { client, general, joins, leaves } = await open(base, account.token);
    await client.calls.joinHuddle(general);
    const self = client.state.self!.id;

    vi.useFakeTimers({ shouldAdvanceTime: true });
    net.lose(account.token, (frame) => frame.type === "ping");
    await vi.advanceTimersByTimeAsync(2000);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(client.state.huddle?.channelId).toBe(general);

    await expect.poll(() => joins(), { timeout: 5000 }).toHaveLength(2);
    await expect
      .poll(() => client.calls.callLog().map((line) => line.text))
      .toContain("Back in the huddle, in the place the server kept.");
    expect(client.state.status).toBe("online");
    expect(leaves()).toEqual([]);
    expect(HuddleSession.prototype.closePeers).not.toHaveBeenCalled();
    expect(tracks[0]!.stop).not.toHaveBeenCalled();
    expect(server.huddles.participants(general)).toEqual([self]);
  });

  it("dials afresh when the server let its place go meanwhile", async () => {
    const { base, account } = await start();
    const { client, general, joins } = await open(base, account.token);
    await client.calls.joinHuddle(general);
    const self = client.state.self!.id;

    await awayPastGrace(account.token, general);
    await expect.poll(() => client.state.status, { timeout: 5000 }).toBe("online");
    await expect.poll(() => joins()).toHaveLength(2);
    expect(HuddleSession.prototype.closePeers).toHaveBeenCalledOnce();
    await expect.poll(() => server.huddles.participants(general)).toEqual([self]);
    // Written when the join's answer arrives, which can be after the server seats it.
    await expect
      .poll(() => client.calls.callLog().map((line) => line.text))
      .toContain("Let into the huddle again.");
    expect(client.state.huddle?.channelId).toBe(general);
  });

  it("ends, and says why, when the server will not let it back in", async () => {
    // One join a minute: the first spends it, so coming back after the place
    // went is refused.
    const { base, account } = await start({ burst: 1 });
    const { client, general } = await open(base, account.token);
    await client.calls.joinHuddle(general);

    await awayPastGrace(account.token, general);
    await expect.poll(() => client.state.status, { timeout: 5000 }).toBe("online");
    await expect.poll(() => client.state.huddle).toBeNull();
    expect(client.state.huddleEnded).toMatchObject({
      channelId: general,
      error: true,
      message: expect.stringMatching(
        /^The huddle ended here after the connection dropped\. Huddle joins are temporarily limited/,
      ),
    });
    expect(tracks[0]!.stop).toHaveBeenCalledOnce();
  });
});

describe("a call joined on another device", () => {
  it("ends here without ending it there, and says so", async () => {
    const { base, account } = await start();
    const laptop = await open(base, account.token);
    await laptop.client.calls.joinHuddle(laptop.general);
    const self = laptop.client.state.self!.id;
    const second = (await new Api(base).login({
      handle: "caller",
      password: "password123",
    })) as SignedIn;
    const phone = await open(base, second.token);
    await phone.client.calls.joinHuddle(phone.general);

    await expect.poll(() => laptop.client.state.huddle).toBeNull();
    expect(laptop.client.state.huddleEnded).toMatchObject({
      channelId: laptop.general,
      error: false,
      message: "You joined this huddle on another device, so it ended here.",
    });
    expect(laptop.leaves()).toEqual([]);
    expect(tracks[0]!.stop).toHaveBeenCalledOnce();
    expect(phone.client.state.huddle?.channelId).toBe(phone.general);
    expect(server.huddles.participants(phone.general)).toEqual([self]);
  });

  it("ends here too when its connection returns after they left there, with the microphone off", async () => {
    const { base, account } = await start();
    const laptop = await open(base, account.token);
    await laptop.client.calls.joinHuddle(laptop.general);
    net.keepDown(account.token);
    await expect.poll(() => laptop.client.state.status).toBe("reconnecting");
    const second = (await new Api(base).login({
      handle: "caller",
      password: "password123",
    })) as SignedIn;
    const phone = await open(base, second.token);
    await phone.client.calls.joinHuddle(phone.general);
    phone.client.calls.leaveHuddle();
    await expect.poll(() => server.huddles.participants(phone.general)).toEqual([]);
    expect(tracks[0]!.stop).not.toHaveBeenCalled();

    await net.restore(account.token);
    net.networkBack();
    await expect.poll(() => laptop.joins(), { timeout: 5000 }).toHaveLength(2);
    await expect.poll(() => laptop.client.state.huddle).toBeNull();
    expect(laptop.client.state.huddleEnded).toMatchObject({
      error: false,
      message: "You joined this huddle on another device, so it ended here.",
    });
    expect(tracks[0]!.stop).toHaveBeenCalledOnce();
    expect(server.huddles.participants(laptop.general)).toEqual([]);

    // Pressing Join there gets in as usual.
    await laptop.client.calls.joinHuddle(laptop.general);
    expect(server.huddles.participants(laptop.general)).toHaveLength(1);
  });
});
