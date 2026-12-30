import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { HttpError } from "./httpError.js";

/** scrypt's parameters: N is 2^ln, r the block size, p the parallelization. */
export interface PasswordCost {
  ln: number;
  r: number;
  p: number;
}

/**
 * OWASP's password storage cheat sheet lists N=2^16, r=8, p=2 as equal to
 * its N=2^17, r=8, p=1. Node runs p in turn, so this takes the same time but
 * half the memory (64 MiB), which matters on a small machine signing two
 * people in at once.
 */
const DEFAULT_PASSWORD_COST: PasswordCost = { ln: 16, r: 8, p: 2 };

/** What made a hash stored without its parameters: Node's defaults. */
const BARE_HASH_COST: PasswordCost = { ln: 14, r: 8, p: 1 };

const KEY_LENGTH = 64;
const PREFIX = "$scrypt$";

/**
 * The most a stored hash may ask of this machine: 256 MiB and about twice
 * the default's work. Whoever can write the users table cannot make a
 * sign-in allocate more than that.
 */
function withinBounds({ ln, r, p }: PasswordCost): boolean {
  const n = 2 ** ln;
  return (
    Number.isInteger(ln) &&
    Number.isInteger(r) &&
    Number.isInteger(p) &&
    ln >= 1 &&
    ln <= 20 &&
    r >= 1 &&
    r <= 32 &&
    p >= 1 &&
    p <= 16 &&
    n * r <= 2 ** 21 &&
    n * r * p <= 2 ** 22
  );
}

function parseCost(text: string): PasswordCost | null {
  const match = /^ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})$/.exec(text);
  if (!match) return null;
  const cost = { ln: Number(match[1]), r: Number(match[2]), p: Number(match[3]) };
  return withinBounds(cost) ? cost : null;
}

const formatCost = ({ ln, r, p }: PasswordCost) => `ln=${ln},r=${r},p=${p}`;

/**
 * The cost new hashes are made at. OWNBASE_PASSWORD_COST (`ln=17,r=8,p=1`)
 * replaces the default for the whole process: a host raises it, and test
 * runs lower it so that thousands of sign-ins stay quick. The server checks
 * it at start, so a bad value never reaches a sign-in.
 */
export function passwordCost(): PasswordCost {
  const text = process.env.OWNBASE_PASSWORD_COST;
  const parsed = text ? parseCost(text) : DEFAULT_PASSWORD_COST;
  if (!parsed)
    throw new Error(
      "OWNBASE_PASSWORD_COST must look like ln=16,r=8,p=2, with N=2^ln at most 2^20 and memory at most 256 MiB.",
    );
  return parsed;
}

/** The cost and key a stored value names, or null for one nothing can match. */
function parseStored(stored: string): { cost: PasswordCost; key: Buffer } | null {
  if (stored.startsWith(PREFIX)) {
    const [cost, key, ...rest] = stored.slice(PREFIX.length).split("$");
    const parsed = parseCost(cost ?? "");
    if (!parsed || rest.length || !/^[0-9a-f]{128}$/.test(key ?? "")) return null;
    return { cost: parsed, key: Buffer.from(key!, "hex") };
  }
  if (!/^[0-9a-f]{128}$/.test(stored)) return null;
  return { cost: BARE_HASH_COST, key: Buffer.from(stored, "hex") };
}

export interface GateLimits {
  /** Jobs running at once. */
  atOnce: number;
  /** Jobs waiting for a slot; past this one is refused. */
  waiting: number;
  /** How long a job waits for a slot before it is refused. */
  waitMs: number;
}

/**
 * Two password derivations at once. Each takes 64 MiB at the default cost,
 * and scrypt is all CPU, so more slots would cost memory on a small machine
 * without signing anyone in sooner. A short queue in front absorbs a few
 * people arriving together, and the wait is short enough that the client's
 * request is still open when the answer comes.
 */
const DERIVATION_LIMITS: GateLimits = { atOnce: 2, waiting: 16, waitMs: 5_000 };

const busy = () =>
  new HttpError(
    429,
    "auth_busy",
    "The workspace is handling other sign-ins. Try again in a moment.",
  );

interface Waiter {
  from: string | undefined;
  start: () => void;
}

/**
 * Who may run a password derivation now. A job waits in line when every slot
 * is taken, and is refused with auth_busy when the line is full or it has
 * waited too long. A job from somewhere (an address) runs only while no other
 * from there does, and it may have one more waiting, so one source flooding
 * the sign-in form takes one slot at most and everyone else gets the other.
 * Jobs from nowhere in particular, such as an admin's reset, only wait in line.
 */
export class DerivationGate {
  private running = 0;
  private readonly runningFrom = new Set<string>();
  private readonly heldBy = new Map<string, number>();
  private readonly line: Waiter[] = [];
  /** Jobs started since the process began, so a test can tell whether one ran. */
  started = 0;

  constructor(private readonly limits: GateLimits = DERIVATION_LIMITS) {}

  async run<T>(from: string | undefined, job: () => Promise<T>): Promise<T> {
    if (from !== undefined && (this.heldBy.get(from) ?? 0) >= 2) throw busy();
    if (this.running >= this.limits.atOnce || (from !== undefined && this.runningFrom.has(from))) {
      if (this.line.length >= this.limits.waiting) throw busy();
      this.hold(from, 1);
      try {
        await this.wait(from);
      } catch (error) {
        this.hold(from, -1);
        throw error;
      }
    } else {
      this.hold(from, 1);
      this.begin(from);
    }
    try {
      return await job();
    } finally {
      this.running--;
      if (from !== undefined) this.runningFrom.delete(from);
      this.hold(from, -1);
      this.next();
    }
  }

  private hold(from: string | undefined, change: number): void {
    if (from === undefined) return;
    const held = (this.heldBy.get(from) ?? 0) + change;
    if (held > 0) this.heldBy.set(from, held);
    else this.heldBy.delete(from);
  }

  private begin(from: string | undefined): void {
    this.running++;
    this.started++;
    if (from !== undefined) this.runningFrom.add(from);
  }

  private wait(from: string | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        from,
        start: () => {
          clearTimeout(timer);
          this.begin(from);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.line.splice(this.line.indexOf(waiter), 1);
        reject(busy());
      }, this.limits.waitMs);
      this.line.push(waiter);
    });
  }

  /** Starts the longest-waiting jobs whose source has nothing running. */
  private next(): void {
    for (let i = 0; i < this.line.length && this.running < this.limits.atOnce;) {
      const waiter = this.line[i]!;
      if (waiter.from !== undefined && this.runningFrom.has(waiter.from)) {
        i++;
        continue;
      }
      this.line.splice(i, 1);
      waiter.start();
    }
  }
}

/** The gate every password derivation in this process goes through. */
export const derivations = new DerivationGate();

async function derive(
  password: string,
  salt: string,
  cost: PasswordCost,
  from: string | undefined,
): Promise<Buffer> {
  return derivations.run(from, () => {
    const { ln, r, p } = cost;
    const N = 2 ** ln;
    // Node refuses a job needing more than maxmem (32 MiB unless given); this
    // is exactly what it needs.
    const maxmem = 128 * r * (N + p + 2);
    // Off the event loop, so calls and chat stay responsive meanwhile.
    return new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, KEY_LENGTH, { N, r, p, maxmem }, (err, key) =>
        err ? reject(err) : resolve(key),
      );
    });
  });
}

/**
 * A new salt and the hash to store, which names the cost that made it so the
 * cost can be raised later without anyone resetting a password. `from` is
 * the address asking, when someone outside does (see DerivationGate).
 */
export async function hashPassword(
  password: string,
  cost: PasswordCost = passwordCost(),
  from?: string,
): Promise<{ hash: string; salt: string }> {
  const salt = randomBytes(16).toString("hex");
  const key = await derive(password, salt, cost, from);
  return { hash: `${PREFIX}${formatCost(cost)}$${key.toString("hex")}`, salt };
}

/**
 * Whether `password` made `storedHash`, at whatever cost the stored value
 * names. A value that names no cost was made at Node's defaults. One that
 * cannot be read, or asks too much, matches nothing.
 */
export async function verifyPassword(
  password: string,
  salt: string,
  storedHash: string,
  from?: string,
): Promise<boolean> {
  const stored = parseStored(storedHash);
  if (!stored) return false;
  const actual = await derive(password, salt, stored.cost, from);
  return actual.length === stored.key.length && timingSafeEqual(actual, stored.key);
}

/**
 * A failed check that costs what a real one does: one derivation at today's
 * cost against a fresh salt. A sign-in for a handle that does not exist, or
 * for a guest, which has no password, runs this, so how long the answer
 * takes does not say which handles have a password behind them.
 */
export async function verifyNoPassword(password: string, from?: string): Promise<false> {
  await derive(password, randomBytes(16).toString("hex"), passwordCost(), from);
  return false;
}

/** Whether a stored hash was made at a cost other than today's, so is worth making again. */
export function needsRehash(storedHash: string): boolean {
  const stored = parseStored(storedHash);
  if (!stored) return false;
  return formatCost(stored.cost) !== formatCost(passwordCost());
}

/** How long a session survives without being used. */
export const SESSION_TTL_MS = 30 * 24 * 3600_000;

export function newSessionToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("hex");
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
