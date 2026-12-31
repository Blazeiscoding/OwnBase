/**
 * How often one caller may do one kind of thing.
 *
 * `burst` is what someone can do at once after sitting idle — opening the app
 * fires a handful of requests together, and a limit that forbade that would be
 * a bug rather than a defence. `perMinute` is the rate it refills at, which is
 * what actually bounds sustained abuse.
 */
interface LimitRule {
  burst: number;
  perMinute: number;
}

/** Everything this server rations, and what it keys each one on. */
export interface Limits {
  /**
   * Sign-in attempts at one handle from one network (an IPv4 address, or an
   * IPv6 /48). Tight, because this is the one a guesser meets, and kept apart
   * per network so that a guesser elsewhere does not spend the real person's.
   * A right password clears it. Registering a handle spends it too.
   */
  authByHandleAndNetwork: LimitRule;
  /**
   * Sign-in attempts at one handle from everywhere together, spent along with
   * the limit above: the most anyone can guess at one account, however many
   * networks they have. Its rate is above one network's, so a single network
   * cannot use it up. Several at once can, and then the real person waits to
   * sign in as well.
   */
  authByHandleAnywhere: LimitRule;
  /**
   * Sign-in attempts from one known device (S3): one that signed in to the
   * handle before, and sends the id it was given then. Spent in place of the
   * two limits above, so guessing from many networks, which can use up the
   * handle's, does not keep its owner out on their own device. As tight as
   * one network's, so a stolen id guesses no faster than a stranger.
   */
  authByKnownDevice: LimitRule;
  /**
   * Passwords given again by someone already signed in, to confirm a change or
   * set a new one, per session: guessing from outside cannot use it up, nor
   * can a stolen session use up the one on the person's other devices.
   */
  authBySession: LimitRule;
  /**
   * Sign-in attempts from one address. Deliberately loose. A workspace on an
   * office LAN reaches the server from a single NAT address, so everyone
   * arriving at nine o'clock shares this budget; tightening it would lock out
   * the whole company to slow one attacker who can simply use another address.
   * The per-handle limits above are what actually protect an account.
   */
  authByAddress: LimitRule;
  /**
   * Single sign-on (P9, P11) begun or come back to from one address, which
   * needs no account. Each sign-in begun is held in memory until it ends, so
   * this bounds how many one address can hold. Looser than `authByAddress`,
   * for the NAT reason: a whole office signing in with its provider at nine
   * spends two each, and must not wait for long.
   */
  ssoByAddress: LimitRule;
  /**
   * Messages one account may send. The burst has to cover an outbox emptying
   * itself after someone has been offline, which is a legitimate rush of
   * writes that must not come back as a failed send.
   */
  post: LimitRule;
  /** Uploads one account may start. Generous enough to drop a folder in at once. */
  upload: LimitRule;
  /**
   * Sockets one address may open. Loose, for the same NAT reason: after a
   * restart everyone behind an office's one address reconnects at once, so
   * the burst covers 200 people with a second device among them.
   */
  socket: LimitRule;
  /** Typing notices, new huddle joins and call signalling from one account. */
  ephemeral: LimitRule;
  /**
   * People one account may ring into a channel's call (K18), each ring a
   * notice with a ring tone on someone else's screen.
   */
  huddleRing: LimitRule;
  /**
   * Posts to one incoming webhook. Whoever holds its URL can post, with no
   * account behind them, so each webhook has a budget of its own rather than
   * spending a person's or starving the app's other webhooks.
   */
  hook: LimitRule;
  /**
   * Webhook posts from one address, counted before the token is looked up, so
   * guessing tokens costs the same as using one. Loose, for the NAT reason.
   */
  hookByAddress: LimitRule;
  /**
   * Calls out to apps that one account causes: slash commands, buttons and
   * form submissions. Each is a request this server makes on their behalf.
   */
  appCall: LimitRule;
  /**
   * Reads anyone may make without an account, such as the workspace's icon,
   * from one address. Loose, for the NAT reason: each client fetches the
   * icon once and keeps it, so a whole office opening at nine fits.
   */
  publicByAddress: LimitRule;
  /**
   * Mail one email address may be sent (G10), whoever asks for it: links to
   * confirm it or set a password, and invites. Spent the same whether or not
   * an account uses the address, so a refusal says nothing about that, and
   * nobody can use this server to fill someone's inbox.
   */
  mailByAddress: LimitRule;
  /**
   * Mail one caller may ask for (G10): an account when signed in, otherwise
   * the network address, for "Forgot password".
   */
  mailByClient: LimitRule;
  /**
   * GIF searches one account may make (K21). Each one the cache cannot answer
   * spends the workspace's quota with its provider, which can be as small as
   * a hundred an hour.
   */
  gifSearch: LimitRule;
  /** GIF pictures one account may fetch through this server (K21): a page of results at once. */
  gifMedia: LimitRule;
  /**
   * Summaries and translations one account may ask the workspace's model for
   * (K30). The model may run on a laptop, where each one keeps it busy a while.
   */
  ai: LimitRule;
  /**
   * Calls another OwnBase server makes about one shared channel (K32): its
   * batches of changes, and the files and pictures its copy fetches. A busy
   * channel sends batches of up to a hundred changes, so this is generous.
   */
  federation: LimitRule;
}

export const DEFAULT_LIMITS: Limits = {
  // One network refills slower than the handle's own limit, so it cannot hold that at empty.
  authByHandleAndNetwork: { burst: 5, perMinute: 1 },
  authByHandleAnywhere: { burst: 20, perMinute: 5 },
  authByKnownDevice: { burst: 5, perMinute: 1 },
  authBySession: { burst: 5, perMinute: 5 },
  authByAddress: { burst: 40, perMinute: 60 },
  ssoByAddress: { burst: 200, perMinute: 200 },
  post: { burst: 60, perMinute: 120 },
  upload: { burst: 20, perMinute: 60 },
  socket: { burst: 300, perMinute: 300 },
  ephemeral: { burst: 60, perMinute: 300 },
  // Ten at once, then two a minute.
  huddleRing: { burst: 10, perMinute: 2 },
  hook: { burst: 30, perMinute: 60 },
  hookByAddress: { burst: 120, perMinute: 240 },
  appCall: { burst: 20, perMinute: 60 },
  publicByAddress: { burst: 120, perMinute: 240 },
  // Three at once, then one each five minutes.
  mailByAddress: { burst: 3, perMinute: 0.2 },
  mailByClient: { burst: 10, perMinute: 2 },
  gifSearch: { burst: 20, perMinute: 30 },
  gifMedia: { burst: 200, perMinute: 600 },
  // Twenty at once, then two a minute: twenty in ten minutes.
  ai: { burst: 20, perMinute: 2 },
  federation: { burst: 300, perMinute: 1200 },
};

/**
 * Calls to apps allowed in flight at once. The rate limit bounds how many
 * start; these bound how many a slow app can hold open, per account and per
 * app, so neither one person nor one app ties up this server's connections.
 */
export const APP_CALLS_IN_FLIGHT = { perAccount: 4, perApp: 16 };

/**
 * Requests to the workspace's model at once (K30): two for the whole
 * workspace, one for each person, and four more waiting up to 20 seconds for
 * a turn. The model may be a laptop that answers one or two at a time, so
 * more at once would only make every one of them time out.
 */
export const AI_CALLS_AT_ONCE = { running: 2, perPerson: 1, waiting: 4, waitMs: 20_000 };

/**
 * Capabilities handed to apps that may be alive at once (INT-01). At the
 * `appCall` rate one account can mint 1,800 response urls in their half hour,
 * so it is the number of accounts that left these unbounded. Past a ceiling
 * the oldest goes; an open modal holds its whole form, so fewer of those.
 */
export const CAPABILITIES_ALIVE = { responseUrls: 10_000, triggers: 10_000, openViews: 2_000 };

/** One limit and whose allowance of it. */
export type LimitKey = readonly [name: keyof Limits, key: string];

interface Bucket {
  tokens: number;
  updatedAt: number;
}

/**
 * A token bucket per caller, held in memory.
 *
 * In memory rather than in the database because the cost of forgetting is one
 * extra burst after a restart, which is not worth a write on every request.
 * A full bucket is indistinguishable from one that never existed, so entries
 * are dropped once they refill and the map stays proportional to who is
 * actually active rather than to everyone who has ever connected.
 */
export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(readonly limits: Limits = DEFAULT_LIMITS) {}

  /**
   * Spends one unit against `key`, or reports how long until it could succeed.
   * Nothing is spent when the answer is no, so a caller being refused does not
   * push its own recovery further away.
   */
  take(name: keyof Limits, key: string, now = Date.now()): { ok: boolean; retryAfterMs: number } {
    return this.takeAll([[name, key]], now);
  }

  /**
   * Spends one unit of each, or of none when any of them is used up, so being
   * refused by one does not run down the others. The wait is the longest of them.
   */
  takeAll(spends: readonly LimitKey[], now = Date.now()): { ok: boolean; retryAfterMs: number } {
    let retryAfterMs = 0;
    const left = spends.map(([name, key]) => {
      const rule = this.limits[name];
      const id = `${name}:${key}`;
      const refillPerMs = rule.perMinute / 60_000;
      const existing = this.buckets.get(id);
      const tokens = existing
        ? Math.min(rule.burst, existing.tokens + (now - existing.updatedAt) * refillPerMs)
        : rule.burst;
      if (tokens < 1) retryAfterMs = Math.max(retryAfterMs, Math.ceil((1 - tokens) / refillPerMs));
      return { id, tokens: tokens - 1 };
    });
    if (retryAfterMs > 0) return { ok: false, retryAfterMs };

    for (const { id, tokens } of left) this.buckets.set(id, { tokens, updatedAt: now });
    this.sweep(now);
    return { ok: true, retryAfterMs: 0 };
  }

  /**
   * Wipes what a key has spent. Used when an attempt turns out to have been
   * legitimate after all, which is what keeps a guessing limit off the backs of
   * the people who are not guessing.
   */
  forget(name: keyof Limits, key: string): void {
    this.buckets.delete(`${name}:${key}`);
  }

  /** Live buckets, so a test can prove this does not grow without end. */
  get size(): number {
    return this.buckets.size;
  }

  /**
   * Drops buckets that have refilled. Only every few seconds: doing it on every
   * request would make each one cost the size of the whole map.
   */
  private sweep(now: number): void {
    if (now - this.lastSweep < 10_000) return;
    this.lastSweep = now;
    for (const [id, bucket] of this.buckets) {
      const name = id.slice(0, id.indexOf(":")) as keyof Limits;
      const rule = this.limits[name];
      if (!rule) {
        this.buckets.delete(id);
        continue;
      }
      const tokens = bucket.tokens + (now - bucket.updatedAt) * (rule.perMinute / 60_000);
      if (tokens >= rule.burst) this.buckets.delete(id);
    }
  }
}
