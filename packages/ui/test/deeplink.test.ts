import { describe, expect, it } from "vitest";
import { desktopLink, pageLink } from "@ownbase/protocol";
import {
  isLoopbackUrl,
  parseDeepLink,
  serverAddress,
  shareableServer,
} from "../src/lib/deeplink.js";
import type { HostingStatus } from "../src/platform.js";

describe("parseDeepLink", () => {
  it("reads a join link with an invite code", () => {
    expect(parseDeepLink("ownbase://join?host=192.168.1.5:8543&code=ABCD1234")).toEqual({
      kind: "join",
      serverUrl: "http://192.168.1.5:8543",
      code: "ABCD1234",
    });
  });

  it("refuses the same link under another app's scheme", () => {
    expect(parseDeepLink("otherapp://join?host=192.168.1.5:8543&code=ABCD1234")).toBeNull();
    expect(
      parseDeepLink("otherapp://message?host=192.168.1.5:8543&channel=C123&id=M456"),
    ).toBeNull();
  });

  it("reads a message permalink", () => {
    expect(parseDeepLink("ownbase://message?host=192.168.1.5:8543&channel=C123&id=M456")).toEqual({
      kind: "message",
      serverUrl: "http://192.168.1.5:8543",
      channelId: "C123",
      messageId: "M456",
    });
  });

  it("reads the browser form of both, from the address's fragment", () => {
    expect(parseDeepLink("https://chat.team.dev/#/join/ABCD1234")).toEqual({
      kind: "join",
      serverUrl: "https://chat.team.dev",
      code: "ABCD1234",
    });
    expect(parseDeepLink("http://192.168.1.5:8543/#/c/C123/m/M456")).toEqual({
      kind: "message",
      serverUrl: "http://192.168.1.5:8543",
      channelId: "C123",
      messageId: "M456",
    });
  });

  it("rejects anything malformed rather than throwing", () => {
    expect(parseDeepLink("not a url")).toBeNull();
    expect(parseDeepLink("https://example.com/join?host=x")).toBeNull();
    expect(parseDeepLink("ownbase://join")).toBeNull();
    expect(parseDeepLink("ownbase://message?host=h&channel=C1")).toBeNull();
    expect(parseDeepLink("ownbase://explode?host=h")).toBeNull();
    expect(parseDeepLink("https://chat.team.dev/")).toBeNull();
    expect(parseDeepLink("https://chat.team.dev/#/join/")).toBeNull();
    expect(parseDeepLink("https://chat.team.dev/#/join/AB%2FCD")).toBeNull();
    expect(parseDeepLink("https://chat.team.dev/#/c/C1/m/M1/extra")).toBeNull();
    expect(parseDeepLink("https://chat.team.dev/#/c/")).toBeNull();
    expect(parseDeepLink("ownbase://conversation?host=h")).toBeNull();
    expect(parseDeepLink("ownbase://conversation?host=h&channel=C%2F1")).toBeNull();
    // Some other site's hash-routed page, rather than a workspace's root.
    expect(parseDeepLink("https://example.com/docs/#/c/C1/m/M1")).toBeNull();
    expect(parseDeepLink("https://example.com/?page=2#/join/ABCD1234")).toBeNull();
  });
});

describe("links", () => {
  const servers = [
    "http://192.168.1.5:8543",
    "https://chat.team.dev",
    "https://chat.team.dev:9443",
    // A plain proxy on port 80: dropping the scheme would add :8543.
    "http://chat.local",
    "http://[fd00::5]:8543",
  ];

  it.each(servers)("lead back to %s in both forms", (serverUrl) => {
    const join = { kind: "join", code: "ABCD1234" } as const;
    const message = { kind: "message", channelId: "C123", messageId: "M456" } as const;
    const conversation = { kind: "conversation", channelId: "C123" } as const;
    const call = { kind: "conversation", channelId: "C123", call: true } as const;
    const desktop = (
      url: string,
      link: typeof join | typeof message | typeof conversation | typeof call,
    ) => desktopLink(serverAddress(url), link);
    for (const build of [pageLink, desktop]) {
      expect(parseDeepLink(build(serverUrl, join))).toEqual({ ...join, serverUrl });
      expect(parseDeepLink(build(serverUrl, message))).toEqual({ ...message, serverUrl });
      expect(parseDeepLink(build(serverUrl, conversation))).toEqual({
        ...conversation,
        serverUrl,
      });
      expect(parseDeepLink(build(serverUrl, call))).toEqual({ ...call, serverUrl });
    }
  });

  it("know which addresses reach only this computer", () => {
    for (const local of [
      "http://localhost:8543",
      "http://127.0.0.1:8543",
      "http://127.4.0.1:8543",
      "http://[::1]:8543",
      "http://app.localhost:8543",
    ]) {
      expect(isLoopbackUrl(local)).toBe(true);
    }
    for (const remote of ["http://192.168.1.5:8543", "https://chat.team.dev", "http://10.0.0.2"]) {
      expect(isLoopbackUrl(remote)).toBe(false);
    }
  });
});

describe("shareableServer", () => {
  const hosting: HostingStatus = {
    running: true,
    phase: "running",
    backgroundAvailable: true,
    port: 8543,
    lanUrls: ["172.28.64.1:8543", "100.101.2.3:8543", "192.168.1.20:8543"],
  };

  it("uses only the live public address owned by this desktop host", () => {
    const open: HostingStatus = {
      ...hosting,
      tunnelAvailable: true,
      openToAll: { phase: "open", url: "https://fresh-link.trycloudflare.com" },
    };
    expect(
      shareableServer({
        baseUrl: "http://localhost:8543",
        publicUrl: "https://stale-link.trycloudflare.com",
        hosting: open,
      }),
    ).toEqual({
      serverUrl: "https://fresh-link.trycloudflare.com",
      alternatives: [],
      localOnly: false,
    });

    expect(
      shareableServer({
        baseUrl: "http://localhost:8543",
        publicUrl: "https://fresh-link.trycloudflare.com",
        hosting: { ...open, openToAll: undefined },
      }),
    ).toEqual({
      serverUrl: "http://192.168.1.20:8543",
      alternatives: ["http://100.101.2.3:8543", "http://172.28.64.1:8543"],
      localOnly: false,
    });
  });
});
