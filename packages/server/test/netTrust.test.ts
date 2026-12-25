import { afterEach, describe, expect, it } from "vitest";
import type { WorkspaceServer } from "../src/index.js";
import {
  isLoopbackOrigin,
  originFromConnection,
  resolveClientAddress,
  TrustedProxies,
} from "../src/netTrust.js";
import { APP_SCOPES } from "@ownbase/protocol";
import { removeDir, startServer, tempDir } from "./harness.js";

describe("where the server thinks it is", () => {
  it("uses the address the connection arrived on", () => {
    expect(originFromConnection("192.168.1.5", 8543)).toBe("http://192.168.1.5:8543");
    expect(originFromConnection("127.0.0.1", 3000)).toBe("http://127.0.0.1:3000");
  });

  it("unwraps an IPv4 address that arrived mapped into IPv6", () => {
    expect(originFromConnection("::ffff:127.0.0.1", 80)).toBe("http://127.0.0.1:80");
  });
});

describe("recognising this machine's own browser", () => {
  it("accepts the page this server served", () => {
    expect(isLoopbackOrigin("http://localhost:8543", 8543)).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:8543", 8543)).toBe(true);
    expect(isLoopbackOrigin("http://[::1]:8543", 8543)).toBe(true);
  });

  it("rejects a page served from anywhere else", () => {
    expect(isLoopbackOrigin("https://evil.example.com", 8543)).toBe(false);
    expect(isLoopbackOrigin("http://evil.example.com:8543", 8543)).toBe(false);
    // A hostname that merely ends in something loopback-looking is not it.
    expect(isLoopbackOrigin("http://notlocalhost:8543", 8543)).toBe(false);
    expect(isLoopbackOrigin("http://localhost.evil.com:8543", 8543)).toBe(false);
  });

  it("rejects another service on this same machine", () => {
    // Loopback is not one trust boundary: a different port is a different
    // program, which has no business claiming this workspace.
    expect(isLoopbackOrigin("http://localhost:9999", 8543)).toBe(false);
  });
});

describe("resolving a rate-limit identity", () => {
  it("uses Cloudflare's address only for an explicitly trusted loopback proxy", () => {
    const headers = {
      "cf-connecting-ip": "203.0.113.7",
      "x-forwarded-for": "198.51.100.4",
    };
    expect(resolveClientAddress("::ffff:127.0.0.1", headers, "cloudflared")).toBe("203.0.113.7");
    expect(resolveClientAddress("::ffff:127.0.0.1", headers)).toBe("127.0.0.1");
  });

  it("never trusts forwarding headers sent by a direct LAN client", () => {
    expect(
      resolveClientAddress(
        "192.168.1.40",
        { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.4" },
        "cloudflared",
      ),
    ).toBe("192.168.1.40");
  });

  it("falls back to the proxy-added end of X-Forwarded-For", () => {
    expect(
      resolveClientAddress(
        "127.0.0.2",
        { "x-forwarded-for": "spoofed, 2001:db8::5" },
        "cloudflared",
      ),
    ).toBe("2001:db8:0:0::/64");
  });

  it("keys IPv6 on its /64, which one machine can fill, and mapped IPv4 as IPv4", () => {
    // Every address in one /64 shares an allowance, however it is written.
    const keys = [
      "2001:db8:1:2::1",
      "2001:DB8:1:2:ffff:ffff:ffff:ffff",
      "2001:db8:1:2::9%eth0",
    ].map((peer) => resolveClientAddress(peer, {}));
    expect(new Set(keys)).toEqual(new Set(["2001:db8:1:2::/64"]));
    // The next /64 is someone else's.
    expect(resolveClientAddress("2001:db8:1:3::1", {})).toBe("2001:db8:1:3::/64");
    // Mapped IPv4 in either spelling is the IPv4 address, behind a proxy too.
    expect(resolveClientAddress("0:0:0:0:0:ffff:c633:6404", {})).toBe("198.51.100.4");
    expect(
      resolveClientAddress("127.0.0.1", { "x-forwarded-for": "::ffff:198.51.100.4" }, "forwarded"),
    ).toBe("198.51.100.4");
  });
});

describe("resolving a rate-limit identity behind --trust-proxy", () => {
  it("uses the hop the proxy wrote at the end of X-Forwarded-For", () => {
    expect(
      resolveClientAddress("127.0.0.1", { "x-forwarded-for": "203.0.113.7" }, "forwarded"),
    ).toBe("203.0.113.7");
    expect(
      resolveClientAddress(
        "::ffff:127.0.0.1",
        { "x-forwarded-for": "198.51.100.1, 2001:DB8::5" },
        "forwarded",
      ),
    ).toBe("2001:db8:0:0::/64");
  });

  it("never believes cf-connecting-ip, which the proxy passes through as the caller sent it", () => {
    const headers = { "cf-connecting-ip": "198.51.100.9", "x-forwarded-for": "203.0.113.7" };
    expect(resolveClientAddress("127.0.0.1", headers, "forwarded")).toBe("203.0.113.7");
    expect(
      resolveClientAddress("127.0.0.1", { "cf-connecting-ip": "198.51.100.9" }, "forwarded"),
    ).toBe("127.0.0.1");
  });

  it("ignores forwarded headers from a peer that is not this machine", () => {
    expect(
      resolveClientAddress("192.168.1.40", { "x-forwarded-for": "203.0.113.7" }, "forwarded"),
    ).toBe("192.168.1.40");
  });
});

describe("resolving a rate-limit identity behind --trusted-proxies", () => {
  const docker = TrustedProxies.parse("172.16.0.0/12, 10.0.0.0/8");

  it("reads addresses and ranges in IPv4, IPv6 and IPv4 written as IPv6", () => {
    const list = TrustedProxies.parse(["192.0.2.7 2001:DB8::/32", "::ffff:10.0.0.0/104"]);
    expect(list.has("192.0.2.7")).toBe(true);
    expect(list.has("192.0.2.8")).toBe(false);
    expect(list.has("2001:db8:ffff::1")).toBe(true);
    expect(list.has("2001:db9::1")).toBe(false);
    expect(list.has("10.200.3.4")).toBe(true);
    expect(list.has("11.0.0.1")).toBe(false);
    // An address the socket reports mapped, in either spelling, is the IPv4 one.
    expect(docker.has("172.31.255.255")).toBe(true);
    expect(docker.has("172.32.0.0")).toBe(false);
    expect(TrustedProxies.parse("10.0.0.0/8").has("0:0:0:0:0:ffff:a00:5")).toBe(true);
    // Host bits past the prefix, as `ip addr` prints a network, are ignored.
    expect(TrustedProxies.parse("172.18.0.1/16").has("172.18.200.9")).toBe(true);
  });

  it("knows private and loopback by name", () => {
    const named = TrustedProxies.parse("private");
    for (const address of ["10.1.2.3", "172.20.0.2", "192.168.1.1", "fd12::1", "127.0.0.1", "::1"])
      expect(named.has(address), address).toBe(true);
    for (const address of ["203.0.113.7", "172.15.0.1", "2001:db8::1", "fe80::1"])
      expect(named.has(address), address).toBe(false);
    expect(TrustedProxies.parse("LOOPBACK").has("127.8.8.8")).toBe(true);
    expect(TrustedProxies.parse("loopback").has("10.0.0.1")).toBe(false);
  });

  it("refuses an entry it cannot read, naming it", () => {
    expect(() => TrustedProxies.parse("")).toThrow(/at least one/);
    expect(() => TrustedProxies.parse("172.16.0.0/33")).toThrow(/"172.16.0.0\/33".*0 to 32/);
    expect(() => TrustedProxies.parse("fd00::/129")).toThrow(/0 to 128/);
    expect(() => TrustedProxies.parse("10.0.0.0/x")).toThrow(/prefix length/);
    expect(() => TrustedProxies.parse("10.0.0.0/")).toThrow(/prefix length/);
    expect(() => TrustedProxies.parse("10.0.0.0/8,proxy.local")).toThrow(/"proxy.local"/);
    expect(() => TrustedProxies.parse("10.0.0/8")).toThrow(/not an address/);
    expect(() => TrustedProxies.parse("fe80::1%eth0")).toThrow(/not an address/);
  });

  it("refuses a list that would trust every caller, or every IPv4 caller", () => {
    expect(() => TrustedProxies.parse("0.0.0.0/0")).toThrow(/"0.0.0.0\/0".*any caller/);
    expect(() => TrustedProxies.parse("10.0.0.0/8,::/0")).toThrow(/"::\/0".*any caller/);
    expect(() => TrustedProxies.parse("::ffff:10.0.0.0/8")).toThrow(
      /"::ffff:10.0.0.0\/8".*every IPv4 address.*::ffff:10.0.0.0\/104/,
    );
    expect(() => TrustedProxies.parse("::ffff:0:0/95")).toThrow(/every IPv4 address/);
    expect(() => TrustedProxies.parse("::/8")).toThrow(/every IPv4 address/);
    const mapped = TrustedProxies.parse("::ffff:0:0/96,fc00::/7");
    expect(mapped.has("203.0.113.7")).toBe(true);
    expect(mapped.has("2001:db8::1")).toBe(false);
    expect(TrustedProxies.parse("::ffff:10.0.0.0/104").has("11.0.0.1")).toBe(false);
  });

  it("takes the rightmost hop that is not a trusted proxy", () => {
    const resolve = (xff: string, peer = "172.18.0.5") =>
      resolveClientAddress(peer, { "x-forwarded-for": xff }, docker);
    expect(resolve("203.0.113.7")).toBe("203.0.113.7");
    // Through two proxies: the inner one's own address is skipped.
    expect(resolve("203.0.113.7, 10.0.0.9")).toBe("203.0.113.7");
    expect(resolve("2001:DB8::5", "::ffff:172.18.0.5")).toBe("2001:db8:0:0::/64");
    // Repeated headers are one list, in order.
    expect(
      resolveClientAddress(
        "10.0.0.2",
        { "x-forwarded-for": ["198.51.100.1", "203.0.113.7"] },
        docker,
      ),
    ).toBe("203.0.113.7");
  });

  it("ignores what a caller put before the hop the proxy wrote", () => {
    // The caller sent "198.51.100.1, 10.0.0.1" itself, hoping to be skipped
    // past; the proxy appended the address it really came from.
    const spoof = { "x-forwarded-for": "198.51.100.1, 10.0.0.1, 203.0.113.7" };
    expect(resolveClientAddress("172.18.0.5", spoof, docker)).toBe("203.0.113.7");
    // Nor does a value that is not an address read on into the caller's part.
    expect(
      resolveClientAddress("172.18.0.5", { "x-forwarded-for": "198.51.100.1, unknown" }, docker),
    ).toBe("172.18.0.5");
    expect(resolveClientAddress("172.18.0.5", { "cf-connecting-ip": "198.51.100.9" }, docker)).toBe(
      "172.18.0.5",
    );
  });

  it("ignores forwarded headers from a peer that is not a trusted proxy", () => {
    const headers = { "x-forwarded-for": "198.51.100.1" };
    expect(resolveClientAddress("203.0.113.7", headers, docker)).toBe("203.0.113.7");
    expect(resolveClientAddress("192.168.1.40", headers, docker)).toBe("192.168.1.40");
    // Loopback counts only when the list names it, unlike --trust-proxy.
    expect(resolveClientAddress("127.0.0.1", headers, docker)).toBe("127.0.0.1");
    expect(resolveClientAddress("127.0.0.1", headers, TrustedProxies.parse("loopback"))).toBe(
      "198.51.100.1",
    );
  });

  it("falls back to the nearest proxy when every hop is one", () => {
    expect(resolveClientAddress("172.18.0.5", { "x-forwarded-for": "10.0.0.3" }, docker)).toBe(
      "10.0.0.3",
    );
    expect(resolveClientAddress("172.18.0.5", {}, docker)).toBe("172.18.0.5");
  });
});

describe("claiming a workspace that has no owner", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string | undefined;
  let base = "";

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    if (dataDir) removeDir(dataDir);
    dataDir = undefined;
  });

  async function start() {
    dataDir = tempDir("claim");
    ({ server, base } = await startServer({
      dataDir,
      rateLimits: {},
    }));
    expect(server.claimCode).toBeTruthy();
  }

  function register(headers: Record<string, string>, claimCode?: string) {
    return fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({
        handle: "owner",
        displayName: "Owner",
        password: "password123",
        ...(claimCode ? { claimCode } : {}),
      }),
    });
  }

  it("refuses a page the owner merely visited, arriving from loopback", async () => {
    await start();
    // The request really is from this machine: it is the browser of whoever is
    // sitting at it. What it is not is something they meant to do.
    const refused = await register({ origin: "https://evil.example.com" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("claim_required");
  });

  it("still lets the page this server served claim it", async () => {
    await start();
    const accepted = await register({ origin: base });
    expect(accepted.status).toBe(201);
  });

  it("requires the claim code when a loopback proxy marks a command-line request as remote", async () => {
    await start();
    const refused = await register({ "cf-connecting-ip": "203.0.113.25" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("claim_required");
  });
});

describe("the url handed to an app", () => {
  let server: WorkspaceServer | undefined;
  let dataDir: string | undefined;

  afterEach(async () => {
    await server?.stop();
    server = undefined;
    if (dataDir) removeDir(dataDir);
    dataDir = undefined;
  });

  async function responseUrlFor(
    opts: { publicUrl?: string; trustProxy?: boolean; trustedProxies?: string },
    headers: Record<string, string>,
  ) {
    dataDir = tempDir("origin");
    const { server: started, base } = await startServer({
      dataDir,
      rateLimits: {},
      allowPrivateHooks: true,
      ...opts,
    });
    server = started;
    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // A configured public URL means this is a served workspace, so even the
      // first account needs the claim code its host printed.
      body: JSON.stringify({
        handle: "alice",
        displayName: "Alice",
        password: "password123",
        ...(server.claimCode ? { claimCode: server.claimCode } : {}),
      }),
    });
    const token = ((await reg.json()) as { token: string }).token;

    // A stub that records the response_url it was handed and answers nothing.
    let seen = "";
    const { createServer } = await import("node:http");
    const stub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seen =
          new URLSearchParams(Buffer.concat(chunks).toString("utf8")).get("response_url") ?? "";
        res.writeHead(200, { "content-type": "application/json" });
        res.end("");
      });
    });
    await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
    const stubPort = (stub.address() as { port: number }).port;

    const app = await (
      await fetch(`${base}/api/apps`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Origin Bot", scopes: APP_SCOPES }),
      })
    ).json();
    await fetch(`${base}/api/apps/${(app as { app: { id: string } }).app.id}/commands`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ command: "/where", url: `http://127.0.0.1:${stubPort}/cmd` }),
    });
    const channelId = server.store.channels.byName("general")!.id;
    // Raw http rather than fetch: `Host` is a forbidden header there and is
    // dropped silently, which would make the forged-Host case prove nothing.
    const { request } = await import("node:http");
    const body = JSON.stringify({ text: "/where now" });
    await new Promise<void>((resolve, reject) => {
      const call = request(
        {
          host: "127.0.0.1",
          port: server!.port,
          path: `/api/channels/${channelId}/commands`,
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
            ...headers,
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve());
        },
      );
      call.on("error", reject);
      call.end(body);
    });
    await new Promise<void>((r) => stub.close(() => r()));
    return seen;
  }

  it("ignores a forged Host, which would send the app's reply elsewhere", async () => {
    // The url carries a token and is where the app posts what it wants to say.
    // Letting the caller choose it means choosing where both of those go.
    const url = await responseUrlFor({}, { host: "evil.example.com" });
    expect(url).not.toContain("evil.example.com");
    expect(url).toContain("127.0.0.1");
  });

  it("ignores forwarded headers from a server that has no proxy", async () => {
    const url = await responseUrlFor(
      {},
      { "x-forwarded-host": "evil.example.com", "x-forwarded-proto": "https" },
    );
    expect(url).not.toContain("evil.example.com");
  });

  it("believes them once a proxy has been declared", async () => {
    const url = await responseUrlFor(
      { trustProxy: true },
      { "x-forwarded-host": "chat.team.dev", "x-forwarded-proto": "https" },
    );
    expect(url.startsWith("https://chat.team.dev/")).toBe(true);
  });

  it("believes them from a proxy --trusted-proxies names", async () => {
    const url = await responseUrlFor(
      { trustedProxies: "loopback" },
      { "x-forwarded-host": "chat.team.dev", "x-forwarded-proto": "https" },
    );
    expect(url.startsWith("https://chat.team.dev/")).toBe(true);
  });

  it("ignores them from any other peer once --trusted-proxies is set", async () => {
    const url = await responseUrlFor(
      { trustedProxies: "172.16.0.0/12" },
      { "x-forwarded-host": "evil.example.com", "x-forwarded-proto": "https" },
    );
    expect(url).not.toContain("evil.example.com");
    expect(url).toContain("127.0.0.1");
  });
});
