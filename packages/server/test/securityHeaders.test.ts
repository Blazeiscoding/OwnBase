import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceServer, type WorkspaceServer } from "../src/index.js";
import { CONTENT_SECURITY_POLICY, CONTENT_SECURITY_POLICY_META } from "../src/securityHeaders.js";

describe("the policy itself", () => {
  function directive(policy: string, name: string): string | undefined {
    return policy
      .split(";")
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(`${name} `))
      ?.slice(name.length)
      .trim();
  }

  it("will not let injected markup become running code", () => {
    // The directive that matters for a chat application, whose whole job is
    // displaying text other people wrote.
    // WebAssembly the app ships may be compiled, for the call noise filter;
    // JavaScript eval may not.
    expect(directive(CONTENT_SECURITY_POLICY, "script-src")).toBe("'self' 'wasm-unsafe-eval'");
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'");
    expect(directive(CONTENT_SECURITY_POLICY, "object-src")).toBe("'none'");
    expect(directive(CONTENT_SECURITY_POLICY, "base-uri")).toBe("'self'");
  });

  it("lets a browser play media from memory and its own address only", () => {
    // The desktop app's page is allowed more, because its main process checks
    // each address; nothing does that for a browser.
    expect(directive(CONTENT_SECURITY_POLICY, "media-src")).toBe("'self' blob:");
  });

  it("refuses to be framed", () => {
    expect(directive(CONTENT_SECURITY_POLICY, "frame-ancestors")).toBe("'none'");
  });
});

describe("the desktop client's copy of it", () => {
  it("says the same thing as the server sends, but for media-src", () => {
    // Two places, one policy. This is what keeps them from drifting apart.
    const here = dirname(fileURLToPath(import.meta.url));
    const html = readFileSync(
      resolve(here, "../../../apps/desktop/src/renderer/index.html"),
      "utf8",
    );
    // Tolerant of how the formatter chooses to lay the element out: it wraps
    // long attributes across lines, which a regex expecting them adjacent
    // would read as the element being absent.
    const found = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
    expect(
      found,
      "the desktop renderer has no Content-Security-Policy meta element",
    ).not.toBeNull();
    expect(found![1]).toBe(CONTENT_SECURITY_POLICY_META);
    expect(
      found![1]!.replace("media-src 'self' blob: http: https:", "media-src 'self' blob:"),
    ).toBe(CONTENT_SECURITY_POLICY.replace("; frame-ancestors 'none'", ""));
  });
});

describe("what the server actually sends", () => {
  let server: WorkspaceServer;
  let dataDir: string;
  let base: string;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "ownbase-headers-"));
    server = await createWorkspaceServer({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mdns: false,
      logger: false,
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    await server.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("puts the headers on an ordinary response", async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.headers.get("content-security-policy")).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends no referrer, so a token in a url cannot travel with a link", async () => {
    // This server puts tokens in urls — a download ticket, a webhook, a
    // response_url — and a referrer would hand one to wherever a link led.
    const res = await fetch(`${base}/api/health`);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });
});
