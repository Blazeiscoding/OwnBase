import {
  HUDDLE_REACTION_MS,
  customEmojiName,
  isCallReaction,
  isDirect,
  isRejoin,
  scheduleAllows,
  type HuddleAskRefusal,
  type EphemeralEvent,
  type HuddleNotes,
  type HuddleRing,
  type ID,
  type ReadySnapshot,
} from "@ownbase/protocol";
import type { EventTo } from "../events/registry.js";
import type { Client, Gateway, HuddleFrame, Huddles, SessionCheck } from "../gateway.js";
import type { RateLimiter } from "../limits.js";
import type { Store } from "../store.js";
import { CallLog } from "./callLog.js";
import { LastDevices } from "./lastDevice.js";

type HuddleJoinResult = Extract<EphemeralEvent, { type: "huddle.join.result" }>;
type Frame<T extends HuddleFrame["type"]> = Extract<HuddleFrame, { type: T }>;

/**
 * How long a place in a huddle waits for its device to come back after that
 * device's connection drops, before it is given up and the others are told.
 * A blip, or the server restarting its socket, then costs the call nothing.
 */
export const HUDDLE_GRACE_MS = 30_000;

/**
 * The same for a device whose page said it was going away as it closed: a
 * closed tab, a reload, or another site opened in it. Not at once, because a
 * proxy in front of the server says so for everyone when its settings are
 * reloaded, and their apps are back within a second or two.
 */
export const HUDDLE_GOING_AWAY_MS = 5_000;

/** The code a socket closes with when its page, or a proxy, goes away (RFC 6455, 7.4.1). */
const GOING_AWAY = 1001;

/**
 * How long a direct message's huddle rings the people in it before whoever
 * has not answered has missed it (E10), and a channel's rings each person
 * someone in it asked to join (K18).
 */
export const HUDDLE_RING_MS = 30_000;

interface Ring {
  state: HuddleRing;
  /** Everyone it rang, who hear each change, whether or not it still rings them. */
  rang: ID[];
  timer: NodeJS.Timeout | null;
  /** A channel's (K18): when each person it rings has missed it. */
  asks?: Map<ID, NodeJS.Timeout>;
}

/**
 * Someone's place in a huddle: the socket of the device in the call, or none
 * while that device's connection is down, until it comes back or `released`
 * gives the place up.
 */
interface Seat {
  client: Client | null;
  released: NodeJS.Timeout | null;
  /** Their hand is up (K17), the how-manieth raised; it goes with the place. */
  hand?: number;
  /** When their last reaction was passed on (K17). */
  reactedAt?: number;
}

/** What call notes (K30b) hear from the rooms: frames, and people coming and going. */
export interface NotesHooks {
  toggle(channelId: ID, userId: ID, on: boolean): void;
  choose(channelId: ID, userId: ID, include: boolean): void;
  joined(channelId: ID, userId: ID): void;
  left(channelId: ID, userId: ID, roomEmpty: boolean): void;
  snapshot(canSee: (channelId: ID) => boolean): HuddleNotes[];
}

export interface HuddleRoomsOptions {
  /** Shared with the gateway and the HTTP side, so one caller has one allowance overall. */
  limiter: RateLimiter | null;
  /** Leaves the note of a ring nobody answered in its conversation (E10). */
  missedCall: (channelId: ID, callerId: ID) => void;
}

/**
 * Who is in which huddle on which device, the rings of direct messages'
 * huddles (E10) and of people asked into a channel's (K18), and the call
 * log. Purely live state: a huddle exists only while people are in it, so
 * none of it is written to the event log or survives a restart. The gateway hands it each signed-in socket's huddle
 * frames and tells it when a socket is gone.
 */
export class HuddleRooms implements Huddles {
  /** channelId -> who is in that channel's huddle, and on which device. */
  private rooms = new Map<ID, Map<ID, Seat>>();
  /** channelId -> the ring of a direct message's huddle just started, or of a channel's asks. */
  private rings = new Map<ID, Ring>();
  /** What happened in huddles lately, for the host (see `CallLog`). */
  readonly calls = new CallLog();
  /** Which sign-in may go on with a call after a drop: the last to join it. */
  private lastDevices = new LastDevices();
  /** How many hands have gone up, which orders them (K17). */
  private handsRaised = 0;
  /** Call notes (K30b), once the AI feature has said how to take them. */
  private notes: NotesHooks | null = null;

  constructor(
    private gateway: Gateway,
    private store: Store,
    private options: HuddleRoomsOptions,
  ) {}

  handle(frame: HuddleFrame, client: Client): void {
    switch (frame.type) {
      case "huddle.join":
        return this.join(frame.channelId, client, frame.requestId);
      case "huddle.leave":
        return this.leaveFrom(frame.channelId, client);
      case "huddle.decline":
        if (this.afford(client.userId)) this.decline(frame.channelId, client.userId);
        return;
      case "huddle.signal":
        if (this.afford(client.userId)) this.relaySignal(frame, client);
        return;
      case "huddle.report":
        if (this.afford(client.userId)) this.report(frame, client);
        return;
      // Spaced out by its own time below, not the shared allowance: a burst
      // of reactions should not hold back someone's typing notices.
      case "huddle.react":
        return this.react(frame, client);
      case "huddle.hand":
        if (this.afford(client.userId)) this.raiseHand(frame, client);
        return;
      // Rationed by an allowance of its own, in `ask`.
      case "huddle.ask":
        return this.ask(frame, client);
      // Only from the device in the call (K30b).
      case "huddle.notes":
        if (this.afford(client.userId) && this.inCallOn(frame.channelId, client))
          this.notes?.toggle(frame.channelId, client.userId, frame.on);
        return;
      case "huddle.notesChoice":
        if (this.afford(client.userId) && this.inCallOn(frame.channelId, client))
          this.notes?.choose(frame.channelId, client.userId, frame.include);
        return;
    }
  }

  /** Hands call notes (K30b) the frames and the comings and goings they follow. */
  useNotes(notes: NotesHooks): void {
    this.notes = notes;
  }

  /** Whether this is the device someone is in the call on. */
  private inCallOn(channelId: ID, client: Client): boolean {
    return this.rooms.get(channelId)?.get(client.userId)?.client === client;
  }

  /** Whether someone has a place in a call, on a device or waiting for it to come back. */
  seated(channelId: ID, userId: ID): boolean {
    return this.rooms.get(channelId)?.has(userId) ?? false;
  }

  /** Silent when refused, as a dropped typing notice is. */
  private afford(userId: ID): boolean {
    return !this.options.limiter || this.options.limiter.take("ephemeral", userId).ok;
  }

  snapshot(userId: ID): Pick<ReadySnapshot, "huddles" | "huddleRings" | "huddleNotes"> {
    const huddles: Record<ID, ID[]> = {};
    for (const [channelId, members] of this.rooms) {
      if (this.store.canAccess(channelId, userId)) huddles[channelId] = [...members.keys()];
    }
    const huddleRings = [...this.rings.values()]
      .filter((ring) => this.hearers(ring).includes(userId))
      .map((ring) => ({ ...ring.state }));
    const huddleNotes = this.notes?.snapshot((channelId) =>
      this.store.canAccess(channelId, userId),
    );
    return { huddles, huddleRings, ...(huddleNotes?.length ? { huddleNotes } : {}) };
  }

  /** How many huddles are going and how many people are in them, for the host's metrics. */
  occupancy(): { huddles: number; people: number } {
    let huddles = 0;
    let people = 0;
    for (const members of this.rooms.values()) {
      if (members.size === 0) continue;
      huddles++;
      people += members.size;
    }
    return { huddles, people };
  }

  /** Participants of one channel's huddle, for tests and diagnostics. */
  participants(channelId: ID): ID[] {
    return [...(this.rooms.get(channelId)?.keys() ?? [])];
  }

  /** A channel's ring as it stands, for tests and diagnostics. */
  ring(channelId: ID): HuddleRing | null {
    const ring = this.rings.get(channelId);
    return ring ? { ...ring.state } : null;
  }

  close(): void {
    for (const room of this.rooms.values())
      for (const seat of room.values()) if (seat.released) clearTimeout(seat.released);
    // Stopping misses nobody's call: the rings end with the huddles, unannounced.
    for (const ring of this.rings.values()) {
      if (ring.timer) clearTimeout(ring.timer);
      for (const timer of ring.asks?.values() ?? []) clearTimeout(timer);
    }
    this.rings.clear();
  }

  private join(channelId: ID, client: Client, requestId: string): void {
    const userId = client.userId;
    // One bounded reply only to this socket, like pong. Room fanout stays
    // admission-rationed.
    const reply = (event: HuddleJoinResult) => this.gateway.tellDevice(client, event);
    const refuse = (message: string, retryAfterMs?: number) =>
      reply({
        type: "huddle.join.result",
        channelId,
        requestId,
        accepted: false,
        message,
        retryAfterMs,
      });
    if (!this.store.canAccess(channelId, userId)) {
      this.calls.add({ channelId, userId, kind: "refused", reason: "no access" });
      refuse("You no longer have access to this conversation.");
      return;
    }
    const shared = this.store.channels.get(channelId)?.sharing;
    if (shared && !shared.ended) {
      this.calls.add({ channelId, userId, kind: "refused", reason: "shared channel" });
      refuse("Calls aren't available in channels shared with another workspace yet.");
      return;
    }
    if (this.store.people.timeout(userId)) {
      this.calls.add({ channelId, userId, kind: "refused", reason: "timed out" });
      refuse("You're timed out, so you can't start or join calls until it ends.");
      return;
    }
    const resuming = isRejoin(requestId);
    if (resuming && this.lastDevices.movedFrom(channelId, userId, client.tokenHash)) {
      // The person joined on another device while this one's connection was
      // down, so it has not heard. Taking the call back would silence both, or,
      // once they left there, put them back in it with the microphone on.
      this.calls.add({ channelId, userId, kind: "refused", reason: "moved to another device" });
      this.gateway.tellDevice(client, { type: "huddle.moved", channelId });
      return;
    }
    let room = this.rooms.get(channelId);
    // Each admitted join can cause at most one later departure broadcast. Leave,
    // disconnect and access revocation must still release the seat when exhausted.
    const admitted = (): boolean => {
      const admission = this.options.limiter?.take("ephemeral", userId);
      if (!admission || admission.ok) return true;
      this.calls.add({ channelId, userId, kind: "refused", reason: "joining too often" });
      refuse(
        `Huddle joins are temporarily limited. Wait ${Math.max(1, Math.ceil(admission.retryAfterMs / 1000))} seconds, then try again.`,
        admission.retryAfterMs,
      );
      return false;
    };
    // Repeated joins are already represented by the room and spend no admission.
    // Nor does going on with the call after a dropped connection, which the
    // others hear nothing of. Joining afresh where this person has a place
    // already, after a reload or from another device, spends one as a first
    // join does, since the others are told.
    const seat = room?.get(userId);
    if (room && seat) {
      const before = seat.client;
      const takesOver = before !== client && !resuming;
      if (takesOver) {
        if (!admitted()) return;
        this.lastDevices.joined(channelId, userId, client.tokenHash);
      }
      if (seat.released) clearTimeout(seat.released);
      seat.released = null;
      seat.client = client;
      if (before !== client) {
        this.calls.add({
          channelId,
          userId,
          kind: "joined",
          reason: before ? "moved from another device" : "came back after a lost connection",
        });
        // The device that had the place ends the call there, rather than
        // talk over this one.
        if (before) this.gateway.tellDevice(before, { type: "huddle.moved", channelId });
      }
      if (takesOver && room.size > 1) this.tellAgain(channelId, userId);
      reply({
        type: "huddle.join.result",
        channelId,
        requestId,
        accepted: true,
        ...this.hands(channelId),
      });
      return;
    }
    if (!admitted()) return;
    const started = !room;
    if (!room) this.rooms.set(channelId, (room = new Map()));
    room.set(userId, { client, released: null });
    this.lastDevices.joined(channelId, userId, client.tokenHash);
    this.calls.add({ channelId, userId, kind: "joined" });
    this.notes?.joined(channelId, userId);
    if (started) this.gateway.contained("huddle ring", () => this.startRing(channelId, userId));
    this.publish(channelId);
    reply({
      type: "huddle.join.result",
      channelId,
      requestId,
      accepted: true,
      ...this.hands(channelId),
    });
  }

  /**
   * Leaving, as a device asks to. Only the device in the call can, or any of
   * the person's while the place waits for its device: a device whose place
   * moved to another may still say it left, and the call goes on there.
   */
  private leaveFrom(channelId: ID, client: Client): void {
    const seat = this.rooms.get(channelId)?.get(client.userId);
    if (!seat || (seat.client && seat.client !== client)) return;
    this.leave(channelId, client.userId, "left");
  }

  leave(channelId: ID, userId: ID, reason: string): void {
    if (this.drop(channelId, userId, reason)) this.publish(channelId);
  }

  /**
   * A socket is gone. A place it held waits for its device to come back
   * (`holdSeat`), whatever other devices the person has online: the place
   * belongs to the device in the call. A socket `revoked` for a reason gives
   * its places up at once, since it is not coming back; those rooms are
   * returned, for the gateway to tell.
   */
  deviceGone(client: Client, revoked: string | null, closeCode?: number): ID[] {
    const wait = closeCode === GOING_AWAY ? HUDDLE_GOING_AWAY_MS : HUDDLE_GRACE_MS;
    const left: ID[] = [];
    for (const [channelId, room] of this.rooms) {
      const seat = room.get(client.userId);
      if (!seat || seat.client !== client) continue;
      if (revoked === null) this.holdSeat(channelId, client.userId, seat, wait);
      else if (this.drop(channelId, client.userId, revoked)) left.push(channelId);
    }
    return left;
  }

  /**
   * Keeps the place of a device whose connection dropped, for it to come
   * back to. If it has not by the end of the `wait`, the place is given up and
   * the others are told, as a departure always was.
   */
  private holdSeat(channelId: ID, userId: ID, seat: Seat, wait: number): void {
    seat.client = null;
    if (seat.released) clearTimeout(seat.released);
    seat.released = setTimeout(() => {
      seat.released = null;
      this.gateway.contained("huddle place", () => {
        // Still this place, and still waiting: nobody came back for it.
        if (this.rooms.get(channelId)?.get(userId) !== seat || seat.client) return;
        this.leave(channelId, userId, "disconnected");
      });
    }, wait);
    seat.released.unref?.();
  }

  /** Takes someone out of a room in memory only; whether they were in it. */
  private drop(channelId: ID, userId: ID, reason: string): boolean {
    const room = this.rooms.get(channelId);
    const seat = room?.get(userId);
    if (!room || !seat) return false;
    if (seat.released) clearTimeout(seat.released);
    room.delete(userId);
    this.calls.add({ channelId, userId, kind: "left", reason });
    if (room.size === 0) this.rooms.delete(channelId);
    this.notes?.left(channelId, userId, room.size === 0);
    return true;
  }

  /**
   * Says someone left and came back, for a place a new page or another device
   * took over: it has none of the old one's connections, so each of the others
   * has to close theirs and make one afresh rather than wait 15 seconds for it
   * to fail. The person never left the room, so rings and notes go on.
   */
  private tellAgain(channelId: ID, userId: ID): void {
    const everyone = this.participants(channelId);
    this.tellRoster(
      channelId,
      everyone.filter((id) => id !== userId),
    );
    this.tellRoster(channelId, everyone);
  }

  private tellRoster(channelId: ID, userIds: ID[], authorized?: SessionCheck): void {
    this.gateway.tellChannel(
      channelId,
      { type: "huddle.participants", channelId, userIds, ...this.hands(channelId) },
      authorized,
    );
  }

  publish(channelId: ID, authorized?: SessionCheck): void {
    this.tellRoster(channelId, this.participants(channelId), authorized);
    this.gateway.contained("huddle ring", () => this.settleRing(channelId));
  }

  private relaySignal(frame: Frame<"huddle.signal">, client: Client): void {
    const { channelId, to, signal } = frame;
    const userId = client.userId;
    // Only relay between the two devices in the same huddle: not to the
    // person's other devices, and not while theirs is reconnecting.
    const room = this.rooms.get(channelId);
    // Refused without a line in the call log: a sender not in the huddle on
    // this device is a stale page, or anyone at all naming any conversation,
    // and written down those would push the host's real lines out of the log.
    if (room?.get(userId)?.client !== client) return;
    const target = room.get(to);
    const refused = !target
      ? "the other person is not in the huddle"
      : !target.client
        ? "the other person's connection is down"
        : !this.store.canAccess(channelId, userId) || !this.store.canAccess(channelId, to)
          ? "no access to the conversation"
          : null;
    // Routes and media notices come by the dozen; the setup is what tells.
    if (refused)
      this.calls.add({
        channelId,
        userId,
        peerId: to,
        kind: "dropped",
        reason: `${signal.kind}: ${refused}`,
      });
    else if (signal.kind === "offer" || signal.kind === "answer")
      this.calls.add({ channelId, userId, peerId: to, kind: signal.kind });
    if (!refused && target?.client && this.gateway.authorized(target.client)) {
      this.gateway.tellDevice(target.client, {
        type: "huddle.signal",
        channelId,
        from: userId,
        signal,
      });
    }
  }

  /** Who has a hand up in a huddle, first raised first, for its roster (K17). */
  private hands(channelId: ID): { hands?: ID[] } {
    const up = [...(this.rooms.get(channelId) ?? [])]
      .filter(([, seat]) => seat.hand !== undefined)
      .sort(([, a], [, b]) => a.hand! - b.hand!)
      .map(([userId]) => userId);
    return up.length > 0 ? { hands: up } : {};
  }

  /** The seat of the device in the call, and only while it can still see the conversation. */
  private seatOf(channelId: ID, client: Client): Seat | null {
    const seat = this.rooms.get(channelId)?.get(client.userId);
    return seat?.client === client && this.store.canAccess(channelId, client.userId) ? seat : null;
  }

  /**
   * Passes a reaction to every device in the huddle, the sender's as well, so
   * each shows it at the same moment. One that comes sooner than
   * `HUDDLE_REACTION_MS` after the last is dropped without a word, as is one
   * that is not an emoji, or names a custom emoji the workspace lacks.
   */
  private react(frame: Frame<"huddle.react">, client: Client): void {
    const { channelId, emoji } = frame;
    const seat = this.seatOf(channelId, client);
    const now = Date.now();
    const custom = customEmojiName(emoji);
    if (
      !seat ||
      now - (seat.reactedAt ?? -Infinity) < HUDDLE_REACTION_MS ||
      !isCallReaction(emoji) ||
      (custom !== null && !this.store.emoji.has(custom))
    )
      return;
    seat.reactedAt = now;
    for (const other of this.rooms.get(channelId)!.values())
      if (other.client && this.gateway.authorized(other.client))
        this.gateway.tellDevice(other.client, {
          type: "huddle.react",
          channelId,
          from: client.userId,
          emoji,
        });
  }

  /** Raises or lowers a hand, and tells the room's roster when that changed it. */
  private raiseHand(frame: Frame<"huddle.hand">, client: Client): void {
    const seat = this.seatOf(frame.channelId, client);
    if (!seat || frame.raised === (seat.hand !== undefined)) return;
    seat.hand = frame.raised ? ++this.handsRaised : undefined;
    this.publish(frame.channelId);
  }

  private report(frame: Frame<"huddle.report">, client: Client): void {
    // A report can come just after either side left, so only the
    // conversation's access is asked, not the room's.
    if (this.store.canAccess(frame.channelId, client.userId))
      this.calls.add({
        channelId: frame.channelId,
        userId: client.userId,
        peerId: frame.peer,
        kind: "report",
        report: frame.report,
      });
  }

  // ---------- rings (E10) ----------

  /**
   * Rings everyone else in a direct message whose huddle this person has
   * just started: not bots, who cannot answer, nor deactivated accounts.
   * Joining a huddle already going rings nobody, and a channel rings only
   * whom someone in its call asks to join (`ask`).
   */
  private startRing(channelId: ID, callerId: ID): void {
    const channel = this.store.channels.get(channelId);
    if (!channel || (channel.type !== "dm" && channel.type !== "group_dm")) return;
    const rang = this.store.channels.memberIds(channelId).filter((id) => {
      if (id === callerId) return false;
      const user = this.store.people.get(id);
      return !!user && !user.isBot && !user.deactivated;
    });
    if (rang.length === 0) return;
    const before = this.rings.get(channelId);
    if (before) this.endRing(channelId, before);
    const startedAt = Date.now();
    const ring: Ring = {
      state: {
        channelId,
        callerId,
        startedAt,
        endsAt: startedAt + HUDDLE_RING_MS,
        ringing: rang,
        answered: [],
        declined: [],
      },
      rang,
      timer: null,
    };
    ring.timer = setTimeout(() => {
      ring.timer = null;
      this.gateway.contained("huddle ring", () => this.endRing(channelId, ring));
    }, HUDDLE_RING_MS);
    ring.timer.unref?.();
    this.rings.set(channelId, ring);
    this.tellRing(ring);
  }

  /**
   * Brings a ring up to date with who is in its huddle: someone it rang who
   * is in the huddle now has answered, and a ring whose caller is no longer
   * in it is over.
   */
  private settleRing(channelId: ID): void {
    const ring = this.rings.get(channelId);
    if (!ring) return;
    const room = this.rooms.get(channelId);
    const { state } = ring;
    const { askedBy } = state;
    if (!askedBy && !room?.has(state.callerId)) return this.endRing(channelId, ring);
    const joined = ring.rang.filter((id) => room?.has(id) && !state.answered.includes(id));
    // In a channel, each person rings only while whoever asked them is in the call.
    const dropped = askedBy
      ? state.ringing.filter((id) => !joined.includes(id) && !room?.has(askedBy[id]!))
      : [];
    if (joined.length === 0 && dropped.length === 0) return;
    for (const id of [...joined, ...dropped]) this.stopAsk(ring, id);
    state.ringing = state.ringing.filter((id) => !joined.includes(id) && !dropped.includes(id));
    state.declined = state.declined.filter((id) => !joined.includes(id));
    state.answered = [...state.answered, ...joined];
    if (state.ringing.length === 0) this.endRing(channelId, ring);
    else this.tellRing(ring);
  }

  private decline(channelId: ID, userId: ID): void {
    const ring = this.rings.get(channelId);
    if (!ring || !ring.state.ringing.includes(userId)) return;
    this.stopAsk(ring, userId);
    ring.state.ringing = ring.state.ringing.filter((id) => id !== userId);
    ring.state.declined = [...ring.state.declined, userId];
    if (ring.state.ringing.length === 0) this.endRing(channelId, ring);
    else this.tellRing(ring);
  }

  /**
   * Stops a ring for everyone. Whoever it was still ringing missed it, and if
   * nobody answered, the conversation is left a note saying so, as from the
   * caller.
   */
  private endRing(channelId: ID, ring: Ring): void {
    if (this.rings.get(channelId) !== ring) return;
    this.rings.delete(channelId);
    if (ring.timer) clearTimeout(ring.timer);
    ring.timer = null;
    for (const id of [...(ring.asks?.keys() ?? [])]) this.stopAsk(ring, id);
    const missed = ring.state.ringing.length > 0;
    ring.state.ringing = [];
    this.tellRing(ring);
    // A channel's call is still there to join, so nothing is left there to say it was missed.
    if (missed && ring.state.answered.length === 0 && !ring.state.askedBy)
      this.gateway.contained("missed call", () =>
        this.options.missedCall(channelId, ring.state.callerId),
      );
  }

  /** Who hears a ring's changes: whoever rang or asked, and everyone it rang. */
  private hearers(ring: Ring): ID[] {
    const { callerId, askedBy } = ring.state;
    return [...new Set([callerId, ...Object.values(askedBy ?? {}), ...ring.rang])];
  }

  private tellRing(ring: Ring): void {
    const event: EventTo<"person"> = { type: "huddle.ring", ring: { ...ring.state } };
    for (const userId of this.hearers(ring))
      this.gateway.contained("huddle ring", () => this.gateway.tellPerson(userId, event));
  }

  private stopAsk(ring: Ring, userId: ID): void {
    const timer = ring.asks?.get(userId);
    if (timer) clearTimeout(timer);
    ring.asks?.delete(userId);
  }

  /**
   * Rings a member of a channel into its call, as someone in the call asked
   * (K18): not a bot, a deactivated account, someone already in it or being
   * rung, nor anyone who could not join it. Someone who paused notifications,
   * is outside the hours they allow them, blocked the asker or was blocked by
   * them is not rung, and the asker hears only that they cannot join, as a
   * decline would say. Each asker has an allowance of rings of their own.
   */
  private ask(frame: Frame<"huddle.ask">, client: Client): void {
    const { channelId, userId } = frame;
    const askerId = client.userId;
    const channel = this.store.channels.get(channelId);
    const user = this.store.people.get(userId);
    if (
      !this.seatOf(channelId, client) ||
      !channel ||
      isDirect(channel.type) ||
      !user ||
      user.isBot ||
      user.deactivated ||
      this.rooms.get(channelId)!.has(userId) ||
      this.rings.get(channelId)?.state.ringing.includes(userId) ||
      !this.store.channels.memberIds(channelId).includes(userId) ||
      !this.store.canAccess(channelId, userId)
    )
      return;
    const refuse = (reason: HuddleAskRefusal, retryAfterMs?: number) =>
      this.gateway.tellDevice(client, {
        type: "huddle.ask.refused",
        channelId,
        userId,
        reason,
        ...(retryAfterMs ? { retryAfterMs } : {}),
      });
    const allowance = this.options.limiter?.take("huddleRing", askerId);
    if (allowance && !allowance.ok) return refuse("limited", allowance.retryAfterMs);
    const now = Date.now();
    if (
      this.store.people.blockedIds(userId).includes(askerId) ||
      this.store.people.blockedIds(askerId).includes(userId) ||
      (user.dndUntil ?? 0) > now ||
      !scheduleAllows(this.store.people.notifySchedule(userId), user.timeZone, now)
    )
      return refuse("unavailable");

    let ring = this.rings.get(channelId);
    if (!ring) {
      ring = {
        state: {
          channelId,
          callerId: askerId,
          startedAt: now,
          endsAt: now,
          ringing: [],
          answered: [],
          declined: [],
          askedBy: {},
        },
        rang: [],
        timer: null,
        asks: new Map(),
      };
      this.rings.set(channelId, ring);
    }
    const { state } = ring;
    state.ringing = [...state.ringing, userId];
    // Asked again, after declining, or after joining and leaving.
    state.declined = state.declined.filter((id) => id !== userId);
    state.answered = state.answered.filter((id) => id !== userId);
    state.askedBy = { ...state.askedBy, [userId]: askerId };
    state.endsAt = now + HUDDLE_RING_MS;
    if (!ring.rang.includes(userId)) ring.rang.push(userId);
    const asked = ring;
    const timer = setTimeout(() => {
      this.gateway.contained("huddle ring", () => this.missAsk(channelId, asked, userId));
    }, HUDDLE_RING_MS);
    timer.unref?.();
    ring.asks!.set(userId, timer);
    this.tellRing(ring);
  }

  /** Someone asked into a channel's call has missed it. */
  private missAsk(channelId: ID, ring: Ring, userId: ID): void {
    if (this.rings.get(channelId) !== ring || !ring.state.ringing.includes(userId)) return;
    ring.asks?.delete(userId);
    ring.state.ringing = ring.state.ringing.filter((id) => id !== userId);
    if (ring.state.ringing.length === 0) this.endRing(channelId, ring);
    else this.tellRing(ring);
  }
}
