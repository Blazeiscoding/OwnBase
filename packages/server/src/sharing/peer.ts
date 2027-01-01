import type { Writable } from "node:stream";
import { getFromUrl, OutboundError, postToUrl, streamFromUrl } from "../outbound.js";
import { refusalAnswer } from "./wire.js";
import { signRequest } from "./signing.js";

/**
 * Calls from this server to the other server of a shared channel (K32),
 * through the same guard as every other call out: no private addresses
 * unless the host allowed them, no redirects, a deadline and a size cap.
 */

/** Why a call to the other server did not give what was asked. */
export class PeerError extends Error {
  constructor(
    /** The other server's status, or null when it could not be reached. */
    readonly status: number | null,
    /** Its error code, or this server's own word for what went wrong. */
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface PeerTarget {
  /** The other server's public address. */
  url: string;
  /** Signs the call; none for the first, unsigned, use of a share code. */
  secret: string | null;
}

export interface PeerCalls {
  post(target: PeerTarget, path: string, body: unknown, timeoutMs?: number): Promise<unknown>;
  get(
    target: PeerTarget,
    path: string,
    maxBytes: number,
    timeoutMs?: number,
  ): Promise<{ type: string; bytes: Buffer }>;
  /**
   * GETs a file into `into` as it comes, at most `maxBytes` of it; `into` is
   * destroyed when the copy fails part way. A refusal is read and thrown.
   */
  download(
    target: PeerTarget,
    path: string,
    maxBytes: number,
    into: Writable,
    timeoutMs?: number,
  ): Promise<{ type: string }>;
}

/** The largest answer to a JSON call: an accept answer lists the channel's people. */
const JSON_MAX_BYTES = 4 * 1024 * 1024;
/** The most of a refusal read in place of a file. */
const REFUSAL_MAX_BYTES = 64 * 1024;

/**
 * Whether `url` may be another server's address: https, or http only where
 * the host allowed private addresses (a LAN, or tests). The secret and every
 * message go over it.
 */
export function peerUrlRefusal(url: string, allowPrivate: boolean): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "That is not a web address.";
  }
  if (parsed.protocol === "https:") return null;
  if (parsed.protocol === "http:" && allowPrivate) return null;
  return "Shared channels need https addresses on both sides.";
}

export function peerCalls(opts: { allowPrivate: boolean; signal: AbortSignal }): PeerCalls {
  const fail = (err: unknown): never => {
    if (err instanceof PeerError) throw err;
    if (err instanceof OutboundError)
      throw new PeerError(
        null,
        "unreachable",
        `The other server could not be reached: ${err.message}.`,
      );
    throw new PeerError(null, "unreachable", "The other server could not be reached.");
  };

  const refusalOf = (status: number, text: string): PeerError => {
    try {
      const parsed = refusalAnswer.safeParse(JSON.parse(text));
      if (parsed.success)
        return new PeerError(
          status,
          parsed.data.error,
          parsed.data.message ?? `The other server refused: ${parsed.data.error}.`,
        );
    } catch {
      /* not JSON */
    }
    return new PeerError(status, "refused", `The other server answered ${status}.`);
  };

  return {
    async post(target, path, body, timeoutMs = 15_000) {
      const text = JSON.stringify(body);
      const headers = target.secret ? signRequest(target.secret, "POST", path, text) : {};
      const res = await postToUrl(target.url + path, text, "application/json", {
        allowPrivate: opts.allowPrivate,
        timeoutMs,
        maxBytes: JSON_MAX_BYTES,
        headers,
        signal: opts.signal,
      }).catch(fail);
      if (res.status < 200 || res.status >= 300) throw refusalOf(res.status, res.body);
      try {
        return JSON.parse(res.body) as unknown;
      } catch {
        throw new PeerError(
          res.status,
          "bad_answer",
          "The other server's answer was not readable.",
        );
      }
    },

    async get(target, path, maxBytes, timeoutMs = 60_000) {
      const headers = target.secret ? signRequest(target.secret, "GET", path, "") : {};
      const res = await getFromUrl(target.url + path, {
        accept: "*/*",
        allowPrivate: opts.allowPrivate,
        timeoutMs,
        maxBytes,
        maxRedirects: 0,
        headers,
        signal: opts.signal,
      }).catch(fail);
      if (res.status < 200 || res.status >= 300)
        throw refusalOf(res.status, res.body.toString("utf8"));
      return { type: res.contentType, bytes: res.body };
    },

    async download(target, path, maxBytes, into, timeoutMs = 60_000) {
      const headers = target.secret ? signRequest(target.secret, "GET", path, "") : {};
      const ok = (status: number) => status >= 200 && status < 300;
      const res = await streamFromUrl(target.url + path, (status) => (ok(status) ? into : null), {
        accept: "*/*",
        allowPrivate: opts.allowPrivate,
        timeoutMs,
        maxBytes,
        keptBytes: REFUSAL_MAX_BYTES,
        headers,
        signal: opts.signal,
      }).catch(fail);
      if (!ok(res.status)) throw refusalOf(res.status, res.body.toString("utf8"));
      return { type: res.contentType };
    },
  };
}
