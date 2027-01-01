import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PeerError, peerCalls } from "../src/sharing/peer.js";

/**
 * A file from the other server of a shared channel (K32) is written where it
 * goes as it comes (item 25 of round 6): never held whole, cut off past the
 * size it was said to be, and its stream destroyed when the copy fails.
 */
let server: Server;
let url: string;
let answer: (res: ServerResponse) => void;
const calls = () => peerCalls({ allowPrivate: true, signal: new AbortController().signal });

beforeEach(async () => {
  server = createServer((_req, res) => answer(res));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

/** A stream that counts what reaches it, and whether it was destroyed with an error. */
function counting() {
  const seen = { bytes: 0, error: null as Error | null, finished: false };
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      seen.bytes += chunk.length;
      done();
    },
    final(done) {
      seen.finished = true;
      done();
    },
  });
  sink.on("error", (err) => (seen.error = err));
  return { sink, seen };
}

const MB = 1024 * 1024;

describe("a file copied from the other server", () => {
  it("reaches its stream while the rest is still to come", async () => {
    let more: () => void = () => {};
    answer = (res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.write(Buffer.alloc(MB, 1));
      more = () => res.end(Buffer.alloc(MB, 2));
    };
    const { sink, seen } = counting();
    const copy = calls().download({ url, secret: null }, "/file", 2 * MB, sink);
    // The first half is there before the second is even sent: nothing waits for the whole.
    await expect.poll(() => seen.bytes).toBe(MB);
    expect(seen.finished).toBe(false);
    more();
    await expect(copy).resolves.toEqual({ type: "application/octet-stream" });
    expect(seen).toMatchObject({ bytes: 2 * MB, finished: true, error: null });
  });

  it("is cut off past the size it was said to be, its stream destroyed", async () => {
    answer = (res) => {
      res.writeHead(200);
      // A peer that keeps sending.
      const send = () => {
        if (!res.destroyed && res.write(Buffer.alloc(64 * 1024, 3))) setImmediate(send);
        else if (!res.destroyed) res.once("drain", send);
      };
      send();
    };
    const { sink, seen } = counting();
    const copy = calls().download({ url, secret: null }, "/file", MB, sink);
    await expect(copy).rejects.toBeInstanceOf(PeerError);
    expect(seen.bytes).toBeLessThanOrEqual(MB);
    expect(seen.finished).toBe(false);
    expect(seen.error).not.toBeNull();
  });

  it("is destroyed when the other side stops part way", async () => {
    answer = (res) => {
      res.writeHead(200, { "content-length": String(2 * MB) });
      res.write(Buffer.alloc(MB, 4), () => res.destroy());
    };
    const { sink, seen } = counting();
    await expect(
      calls().download({ url, secret: null }, "/file", 2 * MB, sink),
    ).rejects.toBeInstanceOf(PeerError);
    expect(seen.finished).toBe(false);
    expect(seen.error).not.toBeNull();
  });

  it("reads a refusal instead, and leaves the stream alone", async () => {
    answer = (res) => {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "file_not_found", message: "No such file." }));
    };
    const sink = new PassThrough();
    const copy = calls().download({ url, secret: null }, "/file", 5, sink);
    await expect(copy).rejects.toMatchObject({ status: 404, code: "file_not_found" });
    expect(sink.destroyed).toBe(false);
    expect(sink.readableLength).toBe(0);
  });
});
