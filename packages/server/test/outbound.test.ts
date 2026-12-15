import { createServer } from "node:http";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { guardedFetch, OutboundError, postToUrl } from "../src/outbound.js";

describe("outbound request deadline", () => {
  it("stops a response that keeps sending bytes before the idle timeout", async () => {
    let peerClosed = false;
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("first");
      let sent = 0;
      const stream = setInterval(() => {
        res.write("next");
        if (++sent === 25) {
          clearInterval(stream);
          res.end();
        }
      }, 20);
      res.on("close", () => {
        peerClosed = true;
        clearInterval(stream);
      });
    });

    try {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("expected a TCP listener");

      const started = performance.now();
      const result = await postToUrl(
        `http://127.0.0.1:${address.port}/stream`,
        "{}",
        "application/json",
        { allowPrivate: true, timeoutMs: 100 },
      ).catch((error: unknown) => error);
      const elapsed = performance.now() - started;

      expect(result).toBeInstanceOf(OutboundError);
      expect((result as OutboundError).code).toBe("timeout");
      expect(elapsed).toBeLessThan(350);
      await expect.poll(() => peerClosed).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe("guardedFetch", () => {
  async function withServer(
    handler: Parameters<typeof createServer>[1],
    run: (base: string) => Promise<void>,
  ) {
    const server = createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a TCP listener");
    try {
      await run(`http://127.0.0.1:${address.port}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  it("refuses a private address without contacting it, and says so without naming a flag", async () => {
    let contacted = false;
    await withServer(
      (_req, res) => {
        contacted = true;
        res.end("{}");
      },
      async (base) => {
        const error = await guardedFetch({})(`${base}/.well-known/openid-configuration`).catch(
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(TypeError);
        expect(((error as TypeError).cause as Error).message).toBe(
          "this server does not call private addresses",
        );
        expect(contacted).toBe(false);
      },
    );
  });

  it("posts a form, reads the answer as fetch does, and hands back a redirect unfollowed", async () => {
    const seen: { method?: string; type?: string; body: string }[] = [];
    await withServer(
      (req, res) => {
        let body = "";
        req.on("data", (chunk: Buffer) => (body += chunk.toString()));
        req.on("end", () => {
          seen.push({ method: req.method, type: req.headers["content-type"], body });
          if (req.url === "/moved") {
            res.writeHead(302, { location: "http://169.254.169.254/" });
            res.end();
            return;
          }
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
      },
      async (base) => {
        // A loopback test server let through, as the option allows tests to.
        const guarded = guardedFetch({ blocked: () => false });
        const answer = await guarded(`${base}/token`, {
          method: "POST",
          body: new URLSearchParams({ grant_type: "authorization_code", code: "fake-code" }),
        });
        expect(answer.ok).toBe(true);
        expect(answer.headers.get("content-type")).toBe("application/json");
        expect(await answer.json()).toEqual({ ok: true });
        expect(seen[0]).toEqual({
          method: "POST",
          type: "application/x-www-form-urlencoded;charset=UTF-8",
          body: "grant_type=authorization_code&code=fake-code",
        });

        const moved = await guarded(`${base}/moved`);
        expect(moved.status).toBe(302);
        expect(moved.headers.get("location")).toBe("http://169.254.169.254/");
      },
    );
  });
});
