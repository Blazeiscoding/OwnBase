import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import { PIECE_BYTES, pieceReader } from "../src/lib/filePieces.js";

/** Reading a large file piece by piece: what is asked for again, and how much at once. */
const PIECE = PIECE_BYTES;
const SIZE = 100 * PIECE;
type Range = readonly [number, number];

/** A reader whose requests are answered by `answer`; `asked` holds each one's range. */
function reading(answer: (range: Range, signal: AbortSignal) => Promise<Blob>) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  const asked: Range[] = [];
  vi.spyOn(client.api, "callBytes").mockImplementation((...[, , opts]) => {
    expect(opts).toMatchObject({ exact: true, cache: "no-store" });
    asked.push(opts!.range!);
    return answer(opts!.range!, opts!.signal!);
  });
  const stop = new AbortController();
  return { read: pieceReader(client, { id: "F1", size: SIZE }, stop.signal), asked, stop };
}
/** What a server holding zeros, but for each piece's number at its start, answers. */
const piece = async ([first, last]: Range) => {
  const bytes = new Uint8Array(last - first + 1);
  for (let at = Math.ceil(first / PIECE) * PIECE; at <= last; at += PIECE)
    bytes[at - first] = at / PIECE;
  return new Blob([bytes]);
};
const nth = (n: number): Range => [n * PIECE, (n + 1) * PIECE - 1];

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("reading a file in pieces", () => {
  it("asks once more for a piece that failed or came short, then says why it failed", async () => {
    const answers = [
      () => Promise.reject(new TypeError("offline")),
      () => piece(nth(3)),
      () => Promise.resolve(new Blob(["short"])),
      () => Promise.reject(new ApiError(503, "http_error")),
    ];
    const { read, asked } = reading(() => answers.shift()!());
    const first = read(...nth(3));
    await vi.advanceTimersByTimeAsync(499);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await first)[0]).toBe(3);

    const second = expect(read(...nth(3))).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(500);
    await second;
    expect(asked).toHaveLength(4);
  });

  it("does not ask again where the answer would be the same, or once it is stopped", async () => {
    let status = 200;
    const { read, asked, stop } = reading(async () => {
      if (status) throw new ApiError(status, "http_error");
      throw new TypeError("offline");
    });
    for (status of [200, 401, 403, 404])
      await expect(read(...nth(0))).rejects.toMatchObject({ status });
    expect(asked).toHaveLength(4);
    status = 0;
    const stopped = expect(read(...nth(0))).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await stopped;
    expect(asked).toHaveLength(5);
  });

  it("keeps four on their way at once, and leaves the rest of the file alone", async () => {
    const answers: (() => void)[] = [];
    const { read, asked } = reading(
      (range) => new Promise((resolve) => answers.push(() => resolve(piece(range)))),
    );
    const spread = Array.from({ length: 12 }, (_, n) => nth(n * 2));
    const all = Promise.all(spread.map((range) => read(...range)));
    expect(asked).toHaveLength(4);
    answers.shift()!();
    await vi.waitFor(() => expect(asked).toHaveLength(5));
    while (asked.length < 12 || answers.length > 0) {
      answers.shift()?.();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect((await all).map((bytes) => bytes[0])).toEqual(spread.map((_, n) => n * 2));
    expect(asked).toEqual(spread);
  });

  it("fetches all of it in one go when much of it is wanted at once", async () => {
    const { read, asked } = reading(piece);
    // Four go at once; 34 more waiting are over a third of the file. From the last to the
    // first, as PDF.js asks for the pages of a PDF that lists them all in one place.
    const backwards = Array.from({ length: 80 }, (_, n) => 79 - n);
    const got = await Promise.all(backwards.map((n) => read(...nth(n))));
    expect(got.map((bytes) => bytes[0])).toEqual(backwards);
    expect(got.every((bytes) => bytes.length === PIECE)).toBe(true);
    expect(asked).toEqual([nth(79), nth(78), nth(77), nth(76), [0, SIZE - 1]]);
    // It is not held on to: what is wanted later is a piece again.
    await read(...nth(90));
    expect(asked.at(-1)).toEqual(nth(90));
  });

  it("reads more at each step of pieces wanted one after another, up to the end", async () => {
    let offline = false;
    const { read, asked } = reading(async (range) => {
      if (offline) throw new ApiError(403, "http_error");
      return piece(range);
    });
    const steps = () => asked.splice(0).map(([first, last]) => [first / PIECE, (last + 1) / PIECE]);
    for (let n = 50; n < 100; n++) {
      const bytes = await read(...nth(n));
      expect([bytes[0], bytes.length]).toEqual([n, PIECE]);
    }
    expect(steps()).toEqual([
      [50, 51],
      [51, 53],
      [53, 57],
      [57, 65],
      [65, 81],
      [81, 97],
      [97, 100],
    ]);
    // One that fails is not kept, and a large piece beside another is read as it is.
    await read(...nth(10));
    offline = true;
    await expect(read(...nth(11))).rejects.toMatchObject({ status: 403 });
    offline = false;
    expect((await read(...nth(11)))[0]).toBe(11);
    await read(12 * PIECE, 20 * PIECE - 1);
    expect(steps()).toEqual([
      [10, 11],
      [11, 13],
      [11, 12],
      [12, 20],
    ]);
  });
});
