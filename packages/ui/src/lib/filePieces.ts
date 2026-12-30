import { ApiError, type WorkspaceClient } from "@ownbase/client-core";
import { endpoints, type FileMeta, type ID } from "@ownbase/protocol";

/**
 * Part of a file, its bytes `first` to `last` inclusive, or as many of them
 * as it has; throws as a fetch does. With `exact`, a server that cannot send a
 * part is refused, rather than read from the file's start.
 */
export const filePart = (
  client: WorkspaceClient,
  id: ID,
  range: readonly [first: number, last: number],
  opts: { signal: AbortSignal; exact?: boolean; cache?: RequestCache },
): Promise<Blob> => client.api.callBytes(endpoints.file, { params: { id } }, { ...opts, range });

/** Reads a file's bytes `first` to `last` inclusive. */
export type ReadPiece = (first: number, last: number) => Promise<Uint8Array>;

/** The pieces PDF.js reads in, unless it knows it needs several side by side. */
export const PIECE_BYTES = 64 * 1024;
/** The most read at once of pieces wanted one after another. */
const ROW_BYTES = 1024 * 1024;
/** Before a failed piece is asked for again: long enough for a line that blinked. */
const AGAIN_AFTER_MS = 500;
/** A piece is given this long, and longer the bigger it is, down to 256 kbit/s. */
const PIECE_MS = 30_000;
const SLOWEST_BYTES_PER_MS = 32;
/** A browser holds six requests to a server at once; the rest of the app needs some. */
const AT_ONCE = 4;
/** This many pieces waiting, over a third of the file between them, are had sooner by fetching it all. */
const MANY = 16;

/** Whether asking again would get the same answer: no access, or a server that sends no pieces. */
const isFinal = (error: unknown): boolean =>
  error instanceof ApiError && [200, 401, 403, 404].includes(error.status);

interface Waiting {
  first: number;
  last: number;
  settle: (bytes: Promise<Uint8Array>) => void;
}

/**
 * Reads pieces of a file, each checked to be exactly what was asked for. One
 * that fails is asked for once more, then fails with the second reason.
 */
export function pieceReader(
  client: WorkspaceClient,
  file: Pick<FileMeta, "id" | "size">,
  signal: AbortSignal,
): ReadPiece {
  const ask = async (first: number, last: number) => {
    const size = last - first + 1;
    const limit = AbortSignal.timeout(PIECE_MS + size / SLOWEST_BYTES_PER_MS);
    const part = await filePart(client, file.id, [first, last], {
      signal: AbortSignal.any([signal, limit]),
      exact: true,
      // The server lets none of this be kept. Unless told so beforehand, Chromium
      // holds requests for one address back until the one before is answered.
      cache: "no-store",
    });
    if (part.size !== size) throw new ApiError(0, "invalid_response");
    return new Uint8Array(await part.arrayBuffer());
  };
  const askTwice: ReadPiece = async (first, last) => {
    try {
      return await ask(first, last);
    } catch (error) {
      if (signal.aborted || isFinal(error)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, AGAIN_AFTER_MS));
    signal.throwIfAborted();
    return ask(first, last);
  };

  const waiting: Waiting[] = [];
  let running = 0;
  /** All of the file, while it is on its way. */
  let all: Promise<Uint8Array> | null = null;

  const next = () => {
    const bytes = waiting.reduce((sum, { first, last }) => sum + last - first + 1, 0);
    if (!all && waiting.length >= MANY && bytes > file.size / 3)
      all = askTwice(0, file.size - 1).finally(() => (all = null));
    if (all) {
      const whole = all;
      for (const { first, last, settle } of waiting.splice(0))
        settle(whole.then((read) => read.slice(first, last + 1)));
    }
    while (running < AT_ONCE && waiting.length > 0) {
      const { first, last, settle } = waiting.shift()!;
      running++;
      settle(
        askTwice(first, last).finally(() => {
          running--;
          next();
        }),
      );
    }
  };
  const queue: ReadPiece = (first, last) =>
    new Promise((settle) => {
      waiting.push({ first, last, settle });
      next();
    });

  /** Where the last piece ended, none yet being NaN, and how much was read there. */
  let row = { end: NaN, size: 0 };
  /** What was read of a row beyond the piece that was wanted. */
  let ahead: { first: number; last: number; bytes: Promise<Uint8Array> } | null = null;
  return (first, last) => {
    let from = ahead;
    if (from && first >= from.first && last <= from.last) row.end = last;
    else {
      const inRow = first === row.end + 1 && last - first < PIECE_BYTES;
      row = { end: last, size: inRow ? Math.min(row.size * 2, ROW_BYTES) : last - first + 1 };
      if (!inRow) return queue(first, last);
      // A long table is read to its end piece by piece, a round trip each, so each step is longer.
      const end = Math.min(first + row.size, file.size) - 1;
      from = ahead = { first, last: end, bytes: queue(first, end) };
      const read = from;
      read.bytes.catch(() => {
        if (ahead === read) ahead = null;
      });
    }
    const start = from.first;
    return from.bytes.then((bytes) => bytes.slice(first - start, last + 1 - start));
  };
}
