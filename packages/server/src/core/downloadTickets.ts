import type { DownloadTicket, ID } from "@ownbase/protocol";
import { hashToken, newSessionToken } from "../auth.js";

/** How long a ticket lasts: long enough for the download it was asked for to start. */
const DOWNLOAD_TICKET_TTL_MS = 60_000;

/** Tickets one account holds at once; past that its oldest goes. */
const TICKETS_PER_ACCOUNT = 64;

const TICKET = /^[a-f0-9]{64}$/;

interface Ticket {
  /** The one download it opens: the path it was issued for. */
  path: string;
  userId: ID;
  sessionHash: string;
  expiresAt: number;
}

/**
 * One-time tickets that stand in for the Authorization header a browser
 * cannot send on the navigation that saves a file. Without one, an auth-gated
 * download would have to be fetched whole into memory first; with one, it is
 * an ordinary navigation the browser streams straight to disk.
 *
 * A ticket opens one path, once, within a minute, for the session that asked
 * for it, so the copy in a URL is worth little for long. Whoever spends one
 * is signed in as that session and checked as its header would be. Kept in
 * memory: a restart costs at most a minute's unspent tickets.
 */
export class DownloadTickets {
  /** In the order issued; every ticket lives as long, so the oldest is first. */
  private readonly tickets = new Map<string, Ticket>();
  private readonly byAccount = new Map<ID, string[]>();

  issue(path: string, userId: ID, sessionHash: string, now = Date.now()): DownloadTicket {
    for (const [hash, ticket] of this.tickets) {
      if (ticket.expiresAt > now) break;
      this.tickets.delete(hash);
    }
    const { token, tokenHash } = newSessionToken();
    const expiresAt = now + DOWNLOAD_TICKET_TTL_MS;
    this.tickets.set(tokenHash, { path, userId, sessionHash, expiresAt });
    const held = (this.byAccount.get(userId) ?? []).filter((hash) => this.tickets.has(hash));
    held.push(tokenHash);
    while (held.length > TICKETS_PER_ACCOUNT) this.tickets.delete(held.shift()!);
    this.byAccount.set(userId, held);
    return { token, expiresAt };
  }

  /**
   * Spends `ticket` on `path`: the session it stands in for, or null. Spent
   * whatever the answer, so a ticket tried on the wrong path is not left to
   * be tried again.
   */
  spend(ticket: string, path: string, now = Date.now()): string | null {
    if (!TICKET.test(ticket)) return null;
    const hash = hashToken(ticket);
    const found = this.tickets.get(hash);
    this.tickets.delete(hash);
    if (!found || found.expiresAt <= now || found.path !== path) return null;
    return found.sessionHash;
  }
}

/** How long a media ticket lasts unused; each use puts it off again. */
const MEDIA_TICKET_IDLE_MS = 10 * 60_000;
/** The most a media ticket lasts, however much it is used. */
const MEDIA_TICKET_MAX_MS = 4 * 3600_000;
/** Media tickets one account holds at once; past that its oldest goes. */
const MEDIA_TICKETS_PER_ACCOUNT = 16;

interface MediaTicket extends Ticket {
  /** When it stops however much it is used. */
  endsAt: number;
}

/**
 * Tickets that let a `<video>` play a file in place. A video asks for its
 * bytes a range at a time, for as long as it plays, by an address that cannot
 * carry the session header, so a one-time ticket would be spent on its first
 * request. A media ticket opens one path, for the session that asked, as many
 * times as it is used within ten minutes of its last use, and four hours at
 * most. Each request it makes is signed in as that session and checked again
 * as the header would be, so signing out or losing access stops it at once.
 */
export class MediaTickets {
  private readonly tickets = new Map<string, MediaTicket>();
  private readonly byAccount = new Map<ID, string[]>();

  issue(path: string, userId: ID, sessionHash: string, now = Date.now()): DownloadTicket {
    for (const [hash, ticket] of this.tickets)
      if (ticket.expiresAt <= now) this.tickets.delete(hash);
    const { token, tokenHash } = newSessionToken();
    const expiresAt = now + MEDIA_TICKET_IDLE_MS;
    const endsAt = now + MEDIA_TICKET_MAX_MS;
    this.tickets.set(tokenHash, { path, userId, sessionHash, expiresAt, endsAt });
    const held = (this.byAccount.get(userId) ?? []).filter((hash) => this.tickets.has(hash));
    held.push(tokenHash);
    while (held.length > MEDIA_TICKETS_PER_ACCOUNT) this.tickets.delete(held.shift()!);
    this.byAccount.set(userId, held);
    return { token, expiresAt };
  }

  /**
   * Uses `ticket` on `path`: the session it stands in for, or null. A ticket
   * tried on another path is forgotten, as a download ticket would be.
   */
  use(ticket: string, path: string, now = Date.now()): string | null {
    if (!TICKET.test(ticket)) return null;
    const hash = hashToken(ticket);
    const found = this.tickets.get(hash);
    if (!found) return null;
    if (found.expiresAt <= now || found.path !== path) {
      this.tickets.delete(hash);
      return null;
    }
    found.expiresAt = Math.min(now + MEDIA_TICKET_IDLE_MS, found.endsAt);
    return found.sessionHash;
  }
}
