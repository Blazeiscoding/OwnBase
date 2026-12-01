import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * How requests between two servers sharing a channel are signed (K32):
 * HMAC-SHA256, with the secret only the two hold, over the time, the method,
 * the path from `/api/federation/` on and a hash of the body as sent. A
 * request more than five minutes from this server's clock is refused, so one
 * captured on its way cannot be replayed much later; changes are numbered,
 * so one replayed sooner changes nothing.
 */
export const FEDERATION_SKEW_MS = 5 * 60_000;

export const TIMESTAMP_HEADER = "x-ownbase-timestamp";
export const SIGNATURE_HEADER = "x-ownbase-signature";

/** The part of a path that is signed: from `/api/federation/`, without any query. */
export function signedPath(url: string): string {
  const path = url.split("?")[0] ?? "";
  const at = path.indexOf("/api/federation/");
  return at === -1 ? path : path.slice(at);
}

function signatureOf(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: Buffer | string,
): Buffer {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  return createHmac("sha256", secret)
    .update(`${timestamp}\n${method.toUpperCase()}\n${signedPath(path)}\n${bodyHash}`)
    .digest();
}

/** The headers that sign a request to another server. */
export function signRequest(
  secret: string,
  method: string,
  path: string,
  body: Buffer | string,
  now = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signatureOf(secret, timestamp, method, path, body).toString("hex"),
  };
}

/** Whether a request was signed with `secret` within the allowed skew. */
export function verifySignature(
  secret: string,
  method: string,
  path: string,
  body: Buffer | string,
  headers: Record<string, string | string[] | undefined>,
  now = Date.now(),
): boolean {
  const timestamp = headers[TIMESTAMP_HEADER];
  const signature = headers[SIGNATURE_HEADER];
  if (typeof timestamp !== "string" || typeof signature !== "string") return false;
  const at = Number(timestamp);
  if (!Number.isSafeInteger(at) || Math.abs(now - at) > FEDERATION_SKEW_MS) return false;
  if (!/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = signatureOf(secret, timestamp, method, path, body);
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/** What proves a server holds a link's secret, for the check before sharing. */
export function proofOf(secret: string, challenge: string): string {
  return createHmac("sha256", secret).update(`verify\n${challenge}`).digest("hex");
}
