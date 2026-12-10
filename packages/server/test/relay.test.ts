import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWorkspaceServer, type WorkspaceServer } from "../src/index.js";
import {
  cloudflareIceServers,
  createRelaySource,
  relayFromEnvironment,
  sharedSecretCredential,
  type CallRelay,
  type SharedSecretRelay,
} from "../src/huddles/relay.js";

const cloudflare = { kind: "cloudflare", keyId: "key-1", apiToken: "token-1" } as const;

/** What Cloudflare's credential endpoint answers, as its documentation shows. */
const answer = (body: unknown, status = 201) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const offered = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: [
        "turn:turn.cloudflare.com:3478?transport=udp",
        "turn:turn.cloudflare.com:53?transport=udp",
        "turns:turn.cloudflare.com:443?transport=tcp",
      ],
      username: "short-lived-user",
      credential: "short-lived-password",
    },
  ],
};

describe("asking Cloudflare for a relay", () => {
  it("asks with the key's token for a day's password, and leaves out port 53", async () => {
    const fetch = vi.fn(async () => answer(offered));
    const servers = await cloudflareIceServers(cloudflare, { fetch });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://rtc.live.cloudflare.com/v1/turn/keys/key-1/credentials/generate-ice-servers",
    );
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer token-1");
    expect(JSON.parse(String(init.body))).toEqual({ ttl: 86400 });
    expect(servers).toEqual([
      { urls: ["stun:stun.cloudflare.com:3478"] },
      {
        urls: [
          "turn:turn.cloudflare.com:3478?transport=udp",
          "turns:turn.cloudflare.com:443?transport=tcp",
        ],
        username: "short-lived-user",
        credential: "short-lived-password",
      },
    ]);
  });

  it("never puts the API token in what it says went wrong", async () => {
    const refusing = vi.fn(async () => answer({}, 403));
    const failure = await cloudflareIceServers(cloudflare, { fetch: refusing }).catch(
      (err: Error) => err,
    );
    expect(String(failure)).not.toContain("token-1");
  });
});

describe("the relay calls are given", () => {
  it("reuses a password for an hour, and asks once for everyone joining at the same time", async () => {
    let now = 0;
    const fetch = vi.fn(async () => answer(offered));
    const source = createRelaySource(cloudflare, { fetch, now: () => now });
    const [first, second] = await Promise.all([source.servers("user-1"), source.servers("user-1")]);
    expect(first).toEqual(second);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 59 * 60 * 1000;
    await source.servers("user-1");
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 61 * 60 * 1000;
    await source.servers("user-1");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("a relay that shares a secret with the server", () => {
  const shared: SharedSecretRelay = {
    kind: "shared-secret",
    urls: ["turn:turn.example.org:3478", "turns:turn.example.org:5349"],
    secret: "the-shared-secret-16",
  };
  const env = (values: Record<string, string>) => (name: string) => values[name];

  it("signs a member's password as coturn checks it, lasting a day", () => {
    // Made with `printf '%s' '1700086400:user-1' | openssl dgst -sha1 -hmac
    // 'the-shared-secret-16' -binary | base64`, not by the code under test.
    expect(sharedSecretCredential(shared, "user-1", 1_700_000_000_000)).toEqual({
      urls: shared.urls,
      username: "1700086400:user-1",
      credential: "grG425QDUFgs4fkCR7JJA1F1zjI=",
    });
    expect(sharedSecretCredential(shared, "user-2", 1_700_000_000_999).credential).toBe(
      "cJ/XtV9ltameAfNdAXsDDnxqiBw=",
    );
  });

  it("gives each member a password of their own, made when they ask", async () => {
    let now = 1_700_000_000_000;
    const source = createRelaySource(shared, { now: () => now });
    const ada = (await source.servers("ada"))[0]!;
    const bo = (await source.servers("bo"))[0]!;
    expect(ada.username).toBe("1700086400:ada");
    expect(bo.username).toBe("1700086400:bo");
    expect(ada.credential).not.toBe(bo.credential);
    now += 60 * 60 * 1000;
    expect((await source.servers("ada"))[0]!.username).toBe("1700090000:ada");
    expect(source.error()).toBeNull();
  });

  it("refuses half of one, a wrong address, a short secret, or two relays", () => {
    const refused = (values: Record<string, string>) => {
      try {
        relayFromEnvironment(env(values));
      } catch (err) {
        return (err as Error).message;
      }
      throw new Error("not refused");
    };
    expect(refused({ TURN_URLS: "turn:turn.example.org:3478" })).toMatch(
      /OWNBASE_TURN_URLS needs OWNBASE_TURN_SECRET/,
    );
    expect(refused({ TURN_SECRET: "the-shared-secret-16" })).toMatch(
      /OWNBASE_TURN_SECRET needs OWNBASE_TURN_URLS/,
    );
    expect(
      refused({ TURN_URLS: "https://turn.example.org", TURN_SECRET: "the-shared-secret-16" }),
    ).toMatch(/starting turn: or turns:/);
    expect(
      refused({
        TURN_URLS: Array(9).fill("turn:turn.example.org:3478").join(","),
        TURN_SECRET: "the-shared-secret-16",
      }),
    ).toMatch(/up to eight/);
    const short = refused({ TURN_URLS: "turn:turn.example.org:3478", TURN_SECRET: "too-short-1" });
    expect(short).toMatch(/at least 16 characters/);
    expect(short).not.toContain("too-short-1");
    expect(
      refused({ TURN_URLS: "turn:turn.example.org:3478", TURN_SECRET: "has a space in it ok" }),
    ).toMatch(/no spaces/);
    expect(
      refused({
        TURN_URLS: "turn:turn.example.org:3478",
        TURN_SECRET: "the-shared-secret-16",
        CLOUDFLARE_TURN_KEY_ID: "key-1",
      }),
    ).toMatch(/Set one call relay/);
  });
});

describe("a workspace given a relay while it runs", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  });

  it("gives calls started afterwards the relay, and keeps it when given one it refuses", async () => {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-relay-"));
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
      iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }],
    });
    const base = `http://127.0.0.1:${server.port}`;
    const { token } = (await (
      await fetch(`${base}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
      })
    ).json()) as { token: string };
    const rtcConfig = async () =>
      (
        (await (
          await fetch(`${base}/api/rtc-config`, { headers: { authorization: `Bearer ${token}` } })
        ).json()) as { iceServers: unknown[] }
      ).iceServers;

    const relay: CallRelay = {
      kind: "custom",
      urls: ["turn:turn.example.org:3478", "turns:turn.example.org:5349"],
      username: "workspace",
      credential: "secret",
    };
    server.setRelay(relay);
    expect(await rtcConfig()).toEqual([
      { urls: "stun:stun.cloudflare.com:3478" },
      {
        urls: ["turn:turn.example.org:3478", "turns:turn.example.org:5349"],
        username: "workspace",
        credential: "secret",
      },
    ]);
    expect(() =>
      server!.setRelay({ ...relay, urls: ["https://turn.example.org"] } as CallRelay),
    ).toThrow();
    expect(await rtcConfig()).toHaveLength(2);
    expect(server.relayError()).toBeNull();
    server.setRelay(null);
    expect(await rtcConfig()).toEqual([{ urls: "stun:stun.cloudflare.com:3478" }]);
  });
});
