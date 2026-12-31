import {
  PROTOCOL_VERSION,
  SOCKET_CLOSE,
  clientMessage,
  isAdministrator,
  type ClientToServer,
  type EventEnvelope,
  type ID,
  type Presence,
  type ReadySnapshot,
  type ServerToClient,
  type SocketRefusal,
  type User,
} from "@ownbase/protocol";
import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { hashToken } from "./auth.js";
import { contain } from "./core/contain.js";
import type { Audiences, OutboxSink } from "./events/outbox.js";
import { eventChannel, type EventTo } from "./events/registry.js";
import { PASSWORD_CHANGE_REQUIRED } from "./httpError.js";
import type { RateLimiter } from "./limits.js";
import type { Store } from "./store.js";

/** How long a stopping server waits for a client to answer that its socket is closing. */
const CLOSE_ANSWER_MS = 1000;

export type SessionCheck = (client: Client) => boolean;

/** Takes over an upgrade to a path other than the members' own. */
export type UpgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer, url: URL) => void;

/** One signed-in socket: a device. */
export interface Client {
  ws: WebSocket;
  userId: ID;
  tokenHash: string;
  alive: boolean;
  /** Its device has gone idle, as it says (E9); every one idle makes the account away. */
  idle?: boolean;
}

/**
 * The startup snapshot without what the gateway itself knows: the features'
 * slices. Everyone comes apart, already written as JSON (`useSnapshot`).
 */
export type FeatureSnapshot = Omit<
  ReadySnapshot,
  | "type"
  | "seq"
  | "replayFrom"
  | "self"
  | "presence"
  | "huddles"
  | "huddleRings"
  | "serverTime"
  | "users"
>;

/**
 * A snapshot written without its `users`, with them added from JSON written
 * once for every connect. The snapshot always has keys, so it ends in `}`.
 */
function withUsers(snapshot: string, usersJson: string): string {
  return `${snapshot.slice(0, -1)},"users":${usersJson}}`;
}

/** Queued past this, a socket's reader is too slow to keep: it is closed. */
const SLOW_READER_BYTES = 2 * 1024 * 1024;

/**
 * Compression for what is big: the snapshot a connect starts with is mostly
 * names and ids, about 530 kB for a workspace of 2,000 people and 23 kB
 * compressed. Smaller frames, typing and most events, go as they are, since
 * compressing each costs more than it saves. Each frame is compressed alone
 * (no context takeover either way), and the server's window is small, which
 * on that snapshot compresses as well as the largest: a socket keeps about
 * 24 kB of compression state, not 256 kB, and the fastest level keeps the
 * snapshot's cost to about a millisecond. The client's window is left to the
 * client: Firefox offers compression without saying it can use a smaller
 * one, and asking for one anyway would refuse its connection. maxPayload
 * still bounds a client's frame after inflating.
 */
const SOCKET_DEFLATE = {
  threshold: 16 * 1024,
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
  serverMaxWindowBits: 11,
  zlibDeflateOptions: { level: 1, memLevel: 5 },
} as const;

/**
 * How long word of someone typing, or of who is here, may wait, so that many
 * such notices reach a socket as one write. Too short to notice, and anything
 * else sent to the socket takes them along.
 */
const NOTICE_WAIT_MS = 200;

const mayWait = (msg: ServerToClient): boolean =>
  msg.type === "ephemeral" && (msg.event.type === "typing" || msg.event.type === "presence");

/**
 * The most a reconnect's snapshot and replay may come to, half the
 * slow-reader limit. Every frame of a handshake is queued in the same turn,
 * so a replay near that limit closed the socket before any of it was sent,
 * and the client asked for the same replay again forever. Past this, the
 * client gets the snapshot alone, as when it is too far behind to replay.
 */
const REPLAY_BYTES = 1024 * 1024;

/**
 * How long someone whose last socket closed still shows as they were before
 * everyone is told they went offline. A client that loses its connection is
 * back within a second or two, and telling everyone twice, offline and then
 * online, was two frames for every connected device; when a proxy or a
 * network drops everyone at once, that came to a million frames for 1,000
 * people.
 */
export const OFFLINE_WAIT_MS = 5_000;

/**
 * The replay's frames, or null when they come to more than `REPLAY_BYTES`.
 * Each event's stored JSON goes in as it is: the same bytes as parsing it and
 * writing `{ type: "event", envelope: { seq, event } }` out again, at a
 * fortieth of the cost, which a thousand people reconnecting at once pay
 * together.
 */
function replayFrames(
  missed: { seq: number; payload: string }[] | null,
): { frames: string[]; bytes: number } | null {
  if (missed === null) return null;
  const frames: string[] = [];
  let bytes = 0;
  for (const { seq, payload } of missed) {
    const frame = `{"type":"event","envelope":{"seq":${seq},"event":${payload}}}`;
    bytes += Buffer.byteLength(frame);
    if (bytes > REPLAY_BYTES) return null;
    frames.push(frame);
  }
  return { frames, bytes };
}

/**
 * Refuses an upgrade over the socket limit with 429 and when to try again,
 * rather than a dropped connection a client cannot tell from a fault.
 */
function tooManySockets(socket: Duplex, retryAfterMs: number): void {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  if (socket.writable) {
    socket.write(
      `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${seconds}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  }
  socket.destroy();
}

export type HuddleFrame = Extract<ClientToServer, { type: `huddle.${string}` }>;

const isHuddleFrame = (msg: ClientToServer): msg is HuddleFrame => msg.type.startsWith("huddle.");

/**
 * What the gateway needs of the live huddles (huddles/rooms.ts): it hands
 * them a signed-in socket's huddle frames and tells them when a socket is
 * gone, and they give the handshake who is in which huddle.
 */
export interface Huddles {
  handle(frame: HuddleFrame, client: Client): void;
  snapshot(userId: ID): Pick<ReadySnapshot, "huddles" | "huddleRings">;
  /**
   * Holds or gives up the places `client` had, for how long by the
   * `closeCode` its socket ended with; the rooms it left now.
   */
  deviceGone(client: Client, revoked: string | null, closeCode?: number): ID[];
  /** Tells a room's audience who is in it now. */
  publish(channelId: ID, authorized?: SessionCheck): void;
  leave(channelId: ID, userId: ID, reason: string): void;
  close(): void;
}

/**
 * Holds every live socket and fans events out to each one's audience, as the
 * event registry declares it (`events/registry.ts`): a conversation's events
 * to whoever can read it, which for a public channel is everyone signed in
 * and otherwise its current members; workspace events to everyone.
 */
export class Gateway implements OutboxSink {
  private clients = new Set<Client>();
  private byUser = new Map<ID, Set<Client>>();
  private heartbeat: NodeJS.Timeout;
  private sockets = new Set<WebSocket>();
  /** Each socket's connection, for holding its frames until the turn ends. */
  private connections = new WeakMap<WebSocket, Duplex>();
  /** Connections holding frames this turn, and the turn's end that sends them. */
  private held = new Set<Duplex>();
  private releasing: NodeJS.Immediate | null = null;
  /** Connections holding only notices that may wait, and the end of that wait. */
  private waiting = new Set<Duplex>();
  private waited: NodeJS.Timeout | null = null;
  /**
   * The bytes of the frames each socket was sent that may be compressed,
   * which are written later. Until then they count in its `bufferedAmount`.
   */
  private compressing = new WeakMap<WebSocket, number>();
  /** Sessions asked about in this turn of the event loop; see `sessionCheck`. */
  private sessionsThisTurn = new Map<string, boolean | "unreadable">();
  private forgetSessions: NodeJS.Immediate | null = null;
  private closing = false;
  private closePromise: Promise<void> | null = null;
  private featureSnapshot: (user: User) => FeatureSnapshot = () => {
    throw new Error("the gateway was attached before the features gave their snapshot");
  };
  private usersJson: () => string = () => {
    throw new Error("the gateway was attached before the features gave their snapshot");
  };
  private liveHuddles: Huddles | null = null;
  /** Upgrades to other paths, which the one listener hands on (J14). */
  private upgrades = new Map<string, UpgradeHandler>();

  constructor(
    private store: Store,
    /** Shared with the HTTP side, so one caller has one allowance overall. */
    private limiter: RateLimiter | null,
    private clientAddress: (request: IncomingMessage) => string,
    /**
     * Told of a failure in a socket callback, which Fastify's error handler
     * never sees: an exception there would otherwise end the process (F03).
     */
    private reportFailure: (err: unknown, where: string) => void,
  ) {
    this.heartbeat = setInterval(() => {
      this.contained("heartbeat", () => {
        const authorized = this.sessionCheck();
        for (const c of [...this.clients]) {
          if (!authorized(c)) continue;
          if (!c.alive) {
            c.ws.terminate();
            continue;
          }
          c.alive = false;
          c.ws.ping();
        }
      });
    }, 30_000);
  }

  /**
   * Runs one socket callback so a throw is reported rather than ending the
   * process. What it was doing may be half done, so callers decide what to
   * close; this only keeps the server up.
   */
  contained(where: string, work: () => void): boolean {
    return contain(work, (err) => this.reportFailure(err, where));
  }

  /**
   * Closes a socket whose state could not be read, so its client reconnects
   * and is checked afresh. 1011 is a server fault, not a refusal: the client
   * keeps its sign-in and tries again, where 4003 would sign it out. Taken out
   * of fan-out first, so nothing more reaches it while it closes.
   */
  private fail(client: Client | null, ws: WebSocket): void {
    // Told about afterwards, not here: telling others reads their sessions,
    // which are failing too, and each failure would tell everyone again.
    if (client) this.contained("unregister", () => this.unregister(client, { later: true }));
    try {
      ws.close(1011, "server error");
    } catch {
      ws.terminate();
    }
  }

  /**
   * What each feature adds to a connect's snapshot, and everyone in the
   * workspace as JSON: the same for every connect, so it is written once
   * while nobody changes rather than once per connect.
   */
  useSnapshot(snapshot: (user: User) => FeatureSnapshot, usersJson: () => string): void {
    this.featureSnapshot = snapshot;
    this.usersJson = usersJson;
  }

  /** The huddles this gateway's sockets are in, given once, before `attach`. */
  useHuddles(huddles: Huddles): void {
    this.liveHuddles = huddles;
  }

  private get huddles(): Huddles {
    if (this.liveHuddles) return this.liveHuddles;
    throw new Error("the gateway was used before the huddles were given to it");
  }

  /**
   * Hands upgrades to `path` to `handler`. Given before `attach`: there is
   * one upgrade listener, since a second would have its sockets destroyed by
   * this one's refusal of every path it does not know.
   */
  useUpgrade(path: string, handler: UpgradeHandler): void {
    this.upgrades.set(path, handler);
  }

  attach(server: HttpServer, path = "/ws"): void {
    if (!this.liveHuddles) throw new Error("the gateway was attached before the huddles were");
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: 128 * 1024,
      perMessageDeflate: SOCKET_DEFLATE,
    });
    server.on("upgrade", (req, socket, head) => {
      if (this.closing) {
        socket.destroy();
        return;
      }
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://localhost");
      } catch {
        // Upgrade events bypass Fastify's request error handler. A malformed
        // absolute target must end this connection rather than the process.
        socket.destroy();
        return;
      }
      const other = this.upgrades.get(url.pathname);
      if (url.pathname !== path && !other) {
        socket.destroy();
        return;
      }
      const upgraded = this.contained("upgrade", () => {
        // Opening sockets is cheap for the caller and not for the server, so it
        // is rationed before the handshake rather than after it. Keyed on the
        // address because there is no account yet to key on.
        const address = this.clientAddress(req);
        const allowed = this.limiter?.take("socket", address);
        if (allowed && !allowed.ok) {
          tooManySockets(socket, allowed.retryAfterMs);
          return;
        }
        if (other) {
          other(req, socket, head, url);
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          this.connections.set(ws, socket);
          this.onConnection(ws);
        });
      });
      if (!upgraded) socket.destroy();
    });
  }

  /**
   * Closes every socket as the server stops, saying so, since clients told to
   * come back try again sooner than ones whose connection just went. A client
   * that does not answer in time is cut off.
   */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    clearInterval(this.heartbeat);
    if (this.goneTimer) clearTimeout(this.goneTimer);
    this.goneTimer = null;
    this.flushAll();
    if (this.forgetSessions) clearImmediate(this.forgetSessions);
    this.forgetSessions = null;
    this.liveHuddles?.close();
    this.closePromise = Promise.all(
      [...this.sockets].map(
        (ws) =>
          new Promise<void>((resolve) => {
            const cutOff = setTimeout(() => ws.terminate(), CLOSE_ANSWER_MS);
            ws.once("close", () => {
              clearTimeout(cutOff);
              resolve();
            });
            ws.close(SOCKET_CLOSE.comeBack, "restarting");
          }),
      ),
    ).then(
      () => {},
      (error: unknown) => {
        // Not kept: closing again ends whatever sockets are left.
        this.closePromise = null;
        throw error;
      },
    );
    return this.closePromise;
  }

  /** Silent when refused: a dropped typing notice is not worth an error frame. */
  private affordEphemeral(userId: ID): boolean {
    return !this.limiter || this.limiter.take("ephemeral", userId).ok;
  }

  /** Whether this account has a socket here now, so is told about changes as they happen. */
  isOnline(userId: ID): boolean {
    return this.byUser.has(userId);
  }

  onlineUserIds(): ID[] {
    return [...this.byUser.keys()];
  }

  /** Sockets open now, signed in or not yet. */
  socketCount(): number {
    return this.sockets.size;
  }

  private presenceListeners = new Set<() => void>();

  /** Called whenever someone's first socket opens or last socket closes. */
  onPresenceChange(listener: () => void): () => void {
    this.presenceListeners.add(listener);
    return () => void this.presenceListeners.delete(listener);
  }

  private presenceChanged(): void {
    for (const listener of this.presenceListeners) {
      try {
        listener();
      } catch {
        // Whoever listens cannot stop a socket from being counted.
      }
    }
  }

  /**
   * Who is online. Everyone else is offline, as clients have always read an
   * account missing from the map; listing every account as offline made each
   * handshake load them all a second time (OPT-13).
   */
  presenceMap(): Record<ID, Presence> {
    const out: Record<ID, Presence> = {};
    // Asked once for everyone, not for each person online on every handshake.
    const away = this.store.people.awayIds();
    for (const id of this.byUser.keys()) out[id] = this.presenceOf(id, away.has(id));
    // Gone, but not yet told so: shown as everyone else still sees them.
    for (const id of this.gone.keys()) {
      const told = this.told.get(id);
      if (told) out[id] = told;
    }
    return out;
  }

  /** Each connected account's presence as everyone was last told it. */
  private told = new Map<ID, Presence>();

  /**
   * Someone's presence (E9): offline with no socket; away when they set
   * themselves away, or when every device of theirs says it is idle; online
   * otherwise.
   */
  private presenceOf(userId: ID, setAway?: boolean): Presence {
    const sockets = this.byUser.get(userId);
    if (!sockets || sockets.size === 0) return "offline";
    if (setAway ?? this.store.people.isAway(userId)) return "away";
    return [...sockets].every((client) => client.idle) ? "away" : "online";
  }

  /**
   * Tells everyone someone's presence when it is not what they were last
   * told, while they are connected; going offline is told as sockets close.
   */
  private tellPresence(userId: ID): void {
    const now = this.presenceOf(userId);
    if (now === "offline" || this.told.get(userId) === now) return;
    this.told.set(userId, now);
    this.contained("presence", () =>
      this.tellEveryone({ type: "presence", userId, presence: now }),
    );
  }

  /** The same for a request that changed it, told before its answer as any change is. */
  refreshPresence(userId: ID): void {
    this.tellPresence(userId);
    this.flushAll();
  }

  private onConnection(ws: WebSocket): void {
    this.sockets.add(ws);
    let client: Client | null = null;
    const authTimer = setTimeout(() => {
      if (!client) ws.terminate();
    }, 10_000);

    ws.on("pong", () => {
      if (client) client.alive = true;
    });

    ws.on("message", (data) => {
      if (this.closing || (client && !this.clients.has(client))) return;
      let msg: ClientToServer;
      try {
        const parsed = clientMessage.safeParse(JSON.parse(String(data)));
        if (!parsed.success) {
          ws.close(SOCKET_CLOSE.invalidMessage, "invalid message");
          return;
        }
        msg = parsed.data;
      } catch {
        return;
      }
      // Session and snapshot reads run here, outside Fastify's error handler.
      // One that throws closes this socket for its client to try again,
      // having sent nothing that depended on the read (F03).
      if (!this.contained("message", () => handle(msg))) this.fail(client, ws);
    });

    const handle = (msg: ClientToServer): void => {
      if (msg.type === "hello" && !client) {
        clearTimeout(authTimer);
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          this.send(ws, {
            type: "error",
            code: "protocol_mismatch",
            message: `server speaks protocol v${PROTOCOL_VERSION}`,
            protocolVersion: PROTOCOL_VERSION,
          });
          ws.close(SOCKET_CLOSE.protocol_mismatch);
          return;
        }
        const tokenHash = hashToken(msg.token);
        const user = this.store.accounts.getSessionUser(tokenHash);
        if (!user) {
          this.refuse(ws, "auth_failed", "invalid token");
          return;
        }
        if (this.store.accounts.mustChangePassword(user.id)) {
          this.refuse(ws, "password_change_required", PASSWORD_CHANGE_REQUIRED);
          return;
        }
        // Everything the handshake reads is read before this socket joins
        // fan-out, so a read that fails announces nobody online (F03).
        const snapshot: Omit<ReadySnapshot, "users"> = {
          type: "ready",
          seq: this.store.currentSeq(),
          replayFrom: null,
          self: user,
          presence: {},
          ...this.huddles.snapshot(user.id),
          serverTime: Date.now(),
          ...this.featureSnapshot(user),
        };
        const users = this.usersJson();
        let missed =
          msg.lastSeq !== null && msg.lastSeq <= snapshot.seq
            ? replayFrames(this.store.storedEventsSince(msg.lastSeq, user.id))
            : null;
        client = { ws, userId: user.id, tokenHash, alive: true };
        this.register(client);
        snapshot.presence = this.presenceMap();
        snapshot.replayFrom = missed === null ? null : msg.lastSeq;
        let ready = withUsers(JSON.stringify(snapshot), users);
        // The snapshot is queued in the same turn as the replay, so it counts too.
        if (missed && Buffer.byteLength(ready) + missed.bytes > REPLAY_BYTES) {
          missed = null;
          snapshot.replayFrom = null;
          ready = withUsers(JSON.stringify(snapshot), users);
        }
        this.sendRaw(ws, ready);
        for (const frame of missed?.frames ?? []) this.sendRaw(ws, frame);
        this.send(ws, { type: "synced", seq: snapshot.seq });
        return;
      }

      if (!client) return;
      if (!this.authorized(client)) return;
      if (msg.type === "ping") {
        this.send(ws, { type: "pong" });
      } else if (msg.type === "typing") {
        // Every keystroke can send one of these, and each fans out to a whole
        // channel, so the cost of sending is far below the cost of delivering.
        if (!this.affordEphemeral(client.userId)) return;
        if (this.store.canAccess(msg.channelId, client.userId)) {
          this.tellChannel(msg.channelId, {
            type: "typing",
            channelId: msg.channelId,
            userId: client.userId,
          });
        }
      } else if (msg.type === "idle") {
        if (!this.affordEphemeral(client.userId)) return;
        client.idle = msg.idle;
        this.tellPresence(client.userId);
      } else if (isHuddleFrame(msg)) {
        this.huddles.handle(msg, client);
      }
    };

    ws.on("close", (code) => {
      this.sockets.delete(ws);
      clearTimeout(authTimer);
      const leaving = client;
      if (leaving) this.contained("close", () => this.unregister(leaving, { closeCode: code }));
    });
    ws.on("error", () => ws.terminate());
  }

  private register(client: Client): void {
    this.clients.add(client);
    let set = this.byUser.get(client.userId);
    const firstSocket = !set;
    if (!set) this.byUser.set(client.userId, (set = new Set()));
    set.add(client);
    if (firstSocket) {
      // Back before anyone was told they left: only a change is told.
      if (!this.gone.delete(client.userId)) this.told.delete(client.userId);
      this.tellPresence(client.userId);
      this.presenceChanged();
    } else {
      // A device in use again makes someone away by idling online.
      this.tellPresence(client.userId);
    }
  }

  /**
   * Forgets a socket. Every in-memory change comes first and cannot fail, so a
   * read that throws while telling others still leaves this person out of
   * fan-out, presence and every huddle (F03); each notice then fails alone.
   * A socket `revoked` for a reason is not coming back for its huddle places.
   */
  private unregister(
    client: Client,
    {
      later = false,
      revoked = null,
      closeCode,
    }: { later?: boolean; revoked?: string | null; closeCode?: number } = {},
  ): void {
    if (!this.clients.delete(client)) return;
    const left = this.huddles.deviceGone(client, revoked, closeCode);
    const set = this.byUser.get(client.userId);
    if (!set) return;
    set.delete(client);
    const offline = set.size === 0;
    if (offline) {
      this.byUser.delete(client.userId);
      this.goneLater(client.userId);
    } else {
      // The devices left may all be idle.
      this.contained("presence", () => this.tellPresence(client.userId));
    }
    if (later) {
      for (const channelId of left) this.departures.huddles.add(channelId);
      if (offline) this.presenceChanged();
      if (left.length > 0 && !this.departures.scheduled) {
        this.departures.scheduled = true;
        setImmediate(() => this.contained("departures", () => this.announceDepartures()));
      }
      return;
    }
    for (const channelId of left) {
      this.contained("huddle departure", () => this.huddles.publish(channelId));
    }
    if (offline) this.presenceChanged();
  }

  /** People whose last socket closed, and when everyone is to be told so. */
  private gone = new Map<ID, number>();
  private goneTimer: NodeJS.Timeout | null = null;

  /** Tells everyone someone went offline, unless they are back by then. */
  private goneLater(userId: ID): void {
    if (!this.told.has(userId)) return; // Nobody was told they were here.
    this.gone.set(userId, Date.now() + OFFLINE_WAIT_MS);
    this.goneTimer ??= setTimeout(() => this.announceGone(), OFFLINE_WAIT_MS).unref();
  }

  private announceGone(): void {
    this.goneTimer = null;
    if (this.closing) return;
    const now = Date.now();
    const due: ID[] = [];
    let next = Infinity;
    for (const [userId, at] of this.gone) {
      if (at <= now) due.push(userId);
      else next = Math.min(next, at);
    }
    for (const userId of due) {
      this.gone.delete(userId);
      this.told.delete(userId);
    }
    if (next !== Infinity)
      this.goneTimer = setTimeout(() => this.announceGone(), next - now).unref();
    if (due.length === 0) return;
    const authorized = this.sessionCheck();
    for (const userId of due)
      this.contained("presence", () =>
        this.tellEveryone({ type: "presence", userId, presence: "offline" }, authorized),
      );
  }

  /**
   * Membership changes also invalidate a call and notify the affected user's
   * devices. Someone removed from a private channel is outside its audience,
   * so its durable `member.left` never reaches them: this notice is the only
   * thing that clears it from their screens. If it cannot be read or sent,
   * their devices reconnect, and the handshake reads their access afresh and
   * drops whatever they may no longer see (F06). The change itself stands.
   */
  updateChannelAccess(channelId: ID, userId: ID): void {
    const told = this.contained("channel access", () => {
      const membership =
        this.store.channels.memberships(userId).find((m) => m.channelId === channelId) ?? null;
      const channel = this.store.canAccess(channelId, userId)
        ? this.store.channels.get(channelId)
        : null;
      if (!channel) this.huddles.leave(channelId, userId, "lost access");
      this.tellPerson(userId, { type: "channel.access", channelId, channel, membership });
    });
    if (!told) this.resynchronizeUser(userId);
  }

  /** Calls left when their sockets failed, not yet told to anyone. */
  private departures = { huddles: new Set<ID>(), scheduled: false };

  /**
   * Tells everyone at once about the calls whose sockets failed, with one
   * session check for the whole batch (F03). A socket whose session cannot
   * be read here fails too and is told about in the next batch, so a
   * failing database costs a read per session, not one per notice per
   * session, and no failure nests inside another.
   */
  private announceDepartures(): void {
    const { huddles } = this.departures;
    this.departures = { huddles: new Set(), scheduled: false };
    if (this.closing) return;
    const authorized = this.sessionCheck();
    for (const channelId of huddles)
      this.contained("huddle departure", () => this.huddles.publish(channelId, authorized));
  }

  /**
   * Who can read a conversation, as `canAccess` says, read once per committed
   * change when `audiences` carries it (F10); null for everyone signed in. A
   * guest is never a member of a conversation that is not public: every way
   * in refuses one.
   */
  private channelAudience(channelId: ID, audiences?: Audiences): Set<ID> | null {
    if (audiences?.has(channelId)) return audiences.get(channelId)!;
    const ch = this.store.channels.get(channelId);
    const audience = !ch
      ? new Set<ID>()
      : ch.type === "public"
        ? null
        : new Set(this.store.channels.memberIds(channelId));
    audiences?.set(channelId, audience);
    return audience;
  }

  /**
   * Fans a durable event out to every connected client allowed to see it.
   * `audiences` carries each channel's audience across the events of one
   * committed change; the caller drops it when that change is out, so it
   * never outlives the committed rows it was read from. Given `only`, it goes
   * to that person's devices alone.
   */
  publish(envelope: EventEnvelope, audiences?: Audiences, only?: ID): void {
    // With nobody signed in there is nobody to read an audience for.
    if (this.clients.size === 0) return;
    if (only !== undefined) return this.fanOut({ type: "event", envelope }, new Set([only]));
    const channelId = eventChannel(envelope.event);
    const audience = channelId === null ? null : this.channelAudience(channelId, audiences);
    this.fanOut({ type: "event", envelope }, audience);
  }

  /**
   * The sockets a fan-out to `audience` reaches: everyone's, or only those of
   * the people in it, found by person rather than by checking every socket
   * here (REV-06). A copy, since a revoked socket leaves the set mid-way.
   */
  private reach(audience: Set<ID> | null): Client[] {
    if (audience === null) return [...this.clients];
    return [...audience].flatMap((userId) => [...(this.byUser.get(userId) ?? [])]);
  }

  /**
   * Whether a socket's session is still signed in, asked once per session in
   * a turn of the event loop however many fan-outs and devices reach it
   * (REV-06, J19). An ended session closes each of its sockets as it is met,
   * as `authorized` does. Signing out, revoking and deactivating tell the
   * gateway at once (`disconnectSession`, `disconnectUser`), which takes the
   * sockets out before any check; what only the database knows, a session
   * that expired, is caught when the turn that asked has ended.
   */
  private sessionCheck(): (client: Client) => boolean {
    const known = this.sessionsThisTurn;
    this.forgetSessions ??= setImmediate(() => {
      this.forgetSessions = null;
      this.sessionsThisTurn.clear();
    });
    return (client) => {
      if (!this.clients.has(client)) return false;
      const key = `${client.tokenHash}\n${client.userId}`;
      let active = known.get(key);
      if (active === undefined) {
        let read: boolean | "unreadable" = "unreadable";
        this.contained("session check", () => {
          read = this.store.accounts.isSessionActive(client.tokenHash, client.userId);
        });
        active = read;
        known.set(key, active);
      }
      // A session that cannot be read is not known to be signed in: send it
      // nothing, and close for its client to reconnect and be asked again (F03).
      if (active === "unreadable") {
        this.fail(client, client.ws);
        return false;
      }
      if (!active) this.revoke(client, "session expired or revoked");
      return active;
    };
  }

  /**
   * Cuts every live socket a person has. Deactivating an account revokes its
   * sessions, but an already-open WebSocket authenticated once and would
   * otherwise keep streaming the workspace to someone who has just been
   * removed from it.
   */
  disconnectUser(userId: ID): void {
    for (const client of [...(this.byUser.get(userId) ?? [])]) {
      this.revoke(client, "account deactivated");
    }
  }

  /**
   * Closes every socket, so each client reconnects and replays from the last
   * event it received. For a committed event that could not be fanned out: a
   * client that went on receiving later events would take the next one as its
   * checkpoint and never ask for the one it missed. Closing stops further
   * frames at once; the close handler unregisters as usual.
   */
  resynchronize(): void {
    for (const client of this.clients) client.ws.close(SOCKET_CLOSE.comeBack, "resynchronize");
  }

  /**
   * Closes one person's sockets for the same reason, taking them out of
   * fan-out at once. Needs no read, so it works when the read that failed
   * is the reason for it.
   */
  resynchronizeUser(userId: ID): void {
    for (const client of [...(this.byUser.get(userId) ?? [])]) {
      this.contained("unregister", () => this.unregister(client));
      client.ws.close(SOCKET_CLOSE.comeBack, "resynchronize");
    }
  }

  disconnectSession(tokenHash: string): void {
    for (const client of [...this.clients]) {
      if (client.tokenHash === tokenHash) this.revoke(client, "signed out");
    }
  }

  private revoke(client: Client, reason: string): void {
    this.send(client.ws, { type: "error", code: "auth_failed", message: reason });
    // Stop fanout and accepting frames immediately, without waiting for the close handshake.
    this.unregister(client, { revoked: reason });
    client.ws.close(SOCKET_CLOSE.auth_failed, reason);
  }

  private refuse(ws: WebSocket, code: SocketRefusal, message: string): void {
    this.send(ws, { type: "error", code, message });
    ws.close(SOCKET_CLOSE[code]);
  }

  authorized(client: Client): boolean {
    return this.sessionCheck()(client);
  }

  anyoneOnline(): boolean {
    return this.byUser.size > 0;
  }

  tellPerson(userId: ID, event: EventTo<"person">): void {
    this.fanOut({ type: "ephemeral", event }, new Set([userId]));
  }

  tellChannel(channelId: ID, event: EventTo<"channel">, authorized?: SessionCheck): void {
    this.fanOut({ type: "ephemeral", event }, this.channelAudience(channelId), authorized);
  }

  tellEveryone(event: EventTo<"everyone">, authorized?: SessionCheck): void {
    this.fanOut({ type: "ephemeral", event }, null, authorized);
  }

  tellMembers(event: EventTo<"members">): void {
    const members = new Set<ID>();
    for (const userId of this.byUser.keys()) {
      const user = this.store.people.get(userId);
      if (user && user.role !== "guest" && !user.deactivated) members.add(userId);
    }
    if (members.size > 0) this.fanOut({ type: "ephemeral", event }, members);
  }

  tellAdmins(event: EventTo<"admins">): void {
    const admins = new Set<ID>();
    for (const userId of this.byUser.keys()) {
      const user = this.store.people.get(userId);
      if (user && isAdministrator(user.role) && !user.deactivated) admins.add(userId);
    }
    if (admins.size > 0) this.fanOut({ type: "ephemeral", event }, admins);
  }

  tellDevice(client: Client, event: EventTo<"device">): void {
    this.send(client.ws, { type: "ephemeral", event });
  }

  private fanOut(
    msg: ServerToClient,
    audience: Set<ID> | null,
    authorized: SessionCheck = this.sessionCheck(),
  ): void {
    const frame = JSON.stringify(msg);
    const later = mayWait(msg);
    for (const c of this.reach(audience)) if (authorized(c)) this.sendRaw(c.ws, frame, later);
  }

  private send(ws: WebSocket, msg: ServerToClient): void {
    this.sendRaw(ws, JSON.stringify(msg));
  }

  private sendRaw(ws: WebSocket, frame: string, later = false): void {
    // A slow reader must reconnect and replay instead of growing an unbounded
    // queue in the host's RAM. Frames still being compressed are queued too,
    // but they say nothing of the reader: a snapshot over the limit, about
    // 9,500 people's, closed every socket at the frame after it, and every
    // client reconnected to the same end forever.
    if (ws.bufferedAmount - (this.compressing.get(ws) ?? 0) > SLOW_READER_BYTES) {
      ws.terminate();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    this.hold(ws, later);
    // A character is three bytes at most, so this misses nothing compressed.
    if (frame.length * 3 < SOCKET_DEFLATE.threshold) {
      ws.send(frame);
      return;
    }
    const bytes = Buffer.byteLength(frame);
    this.compressing.set(ws, (this.compressing.get(ws) ?? 0) + bytes);
    ws.send(frame, () => this.compressing.set(ws, (this.compressing.get(ws) ?? bytes) - bytes));
  }

  /**
   * Holds a connection's frames until the end of this turn of the event loop,
   * so a burst of fan-outs reaches it as one write (J19). With 200 people a
   * write per frame per socket was the largest part of the server's work, and
   * the frames to one socket in one turn came three at a time on average.
   * Order is kept, and every frame goes out in the turn that made it, but for
   * notices sent `later` (`mayWait`). Those stay until their wait ends or
   * something else goes to the same socket, which they go before. In a busy
   * hour with 1,000 people they are seven frames in ten, and a write for each
   * was most of the server's work. They do not wait behind a frame being
   * compressed, a snapshot say: that one is written whenever it is ready, and
   * must not find its connection held.
   */
  private hold(ws: WebSocket, later: boolean): void {
    const connection = this.connections.get(ws);
    if (!connection || this.held.has(connection)) return;
    const corked = this.waiting.has(connection);
    if (later && !this.compressing.get(ws)) {
      this.waiting.add(connection);
      this.waited ??= setTimeout(() => this.flushAll(), NOTICE_WAIT_MS).unref();
    } else {
      this.waiting.delete(connection);
      this.held.add(connection);
      this.releasing ??= setImmediate(() => this.flush());
    }
    if (!corked) connection.cork();
  }

  /** Sends every held frame now, the notices that may wait too. */
  private flushAll(): void {
    if (this.waited) clearTimeout(this.waited);
    this.waited = null;
    for (const connection of this.waiting) this.held.add(connection);
    this.waiting.clear();
    this.flush();
  }

  /**
   * Sends every held frame but notices that may wait: before an HTTP answer,
   * so a change's events still reach sockets before the answer to the request
   * that made it.
   */
  flush(): void {
    if (this.releasing) clearImmediate(this.releasing);
    this.releasing = null;
    const held = [...this.held];
    this.held.clear();
    for (const connection of held) if (!connection.destroyed) connection.uncork();
  }
}
