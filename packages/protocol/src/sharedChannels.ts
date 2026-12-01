import type { ID } from "./entities.js";

/**
 * Shared channels (K32): one channel kept by two OwnBase servers, each with
 * its own copy, members and rules. An owner or admin on one side makes a
 * share code for a channel; an owner or admin on the other pastes it and
 * names their copy. From then on each server sends the other what its own
 * people do there, signed with a secret only the two hold.
 */

/** What every share code starts with, so a pasted code is recognised as one. */
export const SHARE_CODE_PREFIX = "obshare1.";

/** How long a share code works, unused. */
export const SHARE_CODE_TTL_MS = 7 * 24 * 3600_000;

/** What a share code holds: where the sharing server is, which link, and the one-time token. */
export interface ShareCode {
  /** The sharing server's public address, without a trailing slash. */
  url: string;
  /** The link's id on the sharing server. */
  linkId: ID;
  token: string;
}

const toBase64Url = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (text: string): string => {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
};

export function encodeShareCode(code: ShareCode): string {
  return (
    SHARE_CODE_PREFIX + toBase64Url(JSON.stringify({ u: code.url, l: code.linkId, k: code.token }))
  );
}

/** The parts of a pasted share code, or null when it is not one. Spaces around it are ignored. */
export function decodeShareCode(pasted: string): ShareCode | null {
  const trimmed = pasted.trim();
  if (!trimmed.startsWith(SHARE_CODE_PREFIX)) return null;
  try {
    const parts = JSON.parse(fromBase64Url(trimmed.slice(SHARE_CODE_PREFIX.length))) as unknown;
    if (!parts || typeof parts !== "object") return null;
    const { u, l, k } = parts as Record<string, unknown>;
    if (typeof u !== "string" || typeof l !== "string" || typeof k !== "string") return null;
    if (!/^https?:\/\//.test(u) || !l || !k) return null;
    return { url: u.replace(/\/+$/, ""), linkId: l, token: k };
  } catch {
    return null;
  }
}

/**
 * Where a link stands:
 * - `invited`: a share code is out and nobody has used it;
 * - `joining`: this side used a code and waits for the other to answer;
 * - `active`: both sides send each other what happens in the channel;
 * - `ended`: either side stopped sharing. Both keep what they have.
 */
export type SharedLinkState = "invited" | "joining" | "active" | "ended";

/** A shared channel as an owner or admin sees it in Workspace settings. */
export interface SharedChannelLink {
  id: ID;
  /** The channel on this server; null only while joining. */
  channelId: ID | null;
  state: SharedLinkState;
  /** The other workspace's name, once known. */
  peerName: string;
  /** The other server's address, once known. */
  peerUrl: string | null;
  /** When the share code stops working, while invited. */
  codeExpiresAt: number | null;
  createdAt: number;
  createdBy: ID;
  endedAt: number | null;
  /** Changes made here that the other server has not confirmed yet. */
  waiting: number;
  /** Why the last try to reach the other server failed, until one succeeds. */
  lastError: string | null;
  lastErrorAt: number | null;
  /** When the other server last confirmed something. */
  lastDeliveredAt: number | null;
}

/**
 * What a channel says about its sharing, for everyone who can read it: the
 * other workspace's name, and whether the sharing has stopped.
 */
export interface ChannelSharing {
  workspace: string;
  ended?: true;
}
