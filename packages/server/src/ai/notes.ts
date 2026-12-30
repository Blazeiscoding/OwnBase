import type { HuddleNotes, ID } from "@ownbase/protocol";
import { HttpError } from "../httpError.js";
import type { NotesSetup } from "./feature.js";

/**
 * How long after someone leaves, or the notes end, a piece they began before
 * then still comes in: their device sends what it had when it heard, so the
 * last words are not lost. Nothing begun later is taken.
 */
const NOTES_GRACE_MS = 3000;

/** One piece of what someone said, written down. */
interface NotesLine {
  userId: ID;
  /** When the piece began, as their device said. */
  at: number;
  text: string;
}

/** Notes that have ended, to be written up and posted. */
export interface FinishedNotes {
  state: HuddleNotes;
  setup: NotesSetup;
  /** Everyone who was in the call while notes were taken. */
  joined: ID[];
  lines: NotesLine[];
  /** Why the last piece that could not be written down was lost, for each person who lost one. */
  failed: ReadonlyMap<ID, string>;
}

export interface CallNotesDeps {
  /** Where notes go, or null while they are off. */
  setup: () => NotesSetup | null;
  seated: (channelId: ID, userId: ID) => boolean;
  participants: (channelId: ID) => ID[];
  /** Tells everyone who can see the call. */
  tell: (channelId: ID, notes: HuddleNotes | null) => void;
  /** Writes one piece of audio down; throws with words when it cannot. */
  transcribe: (setup: NotesSetup, audio: { bytes: Buffer; mime: string }) => Promise<string>;
  /** Writes the notes up and posts them. */
  finish: (notes: FinishedNotes) => Promise<void>;
  graceMs?: number;
}

interface Live {
  state: HuddleNotes;
  setup: NotesSetup;
  joined: Set<ID>;
  lines: NotesLine[];
  failed: Map<ID, string>;
  /** Pieces still being written down, which the write-up waits for. */
  pending: Set<Promise<void>>;
  /** When each person who left the call left it. */
  left: Map<ID, number>;
  endedAt: number | null;
}

/**
 * Notes in calls (K30b), in memory only. Anyone in a call can start them;
 * nobody's voice is accepted until they choose Include me, and only while
 * they are in the call. Each piece is written down and dropped; the words
 * are kept until the notes end, when the call ends or whoever started them
 * stops them (anyone in the call, once the starter has left), and then
 * posted. Nothing is written to disk on the way.
 */
export class CallNotes {
  private live = new Map<ID, Live>();
  /** Notes that ended, waiting a moment for their last pieces. */
  private closing = new Set<Live>();

  constructor(private readonly deps: CallNotesDeps) {}

  toggle(channelId: ID, userId: ID, on: boolean): void {
    const live = this.live.get(channelId);
    if (on) {
      if (live || !this.deps.seated(channelId, userId)) return;
      const setup = this.deps.setup();
      if (!setup) return;
      const state: HuddleNotes = {
        channelId,
        startedBy: userId,
        startedAt: Date.now(),
        host: setup.host,
        included: [],
        leftOut: [],
      };
      this.live.set(channelId, {
        state,
        setup,
        joined: new Set(this.deps.participants(channelId)),
        lines: [],
        failed: new Map(),
        pending: new Set(),
        left: new Map(),
        endedAt: null,
      });
      this.deps.tell(channelId, state);
      return;
    }
    if (!live) return;
    const starter = live.state.startedBy;
    if (userId !== starter && this.deps.seated(channelId, starter)) return;
    void this.end(channelId);
  }

  choose(channelId: ID, userId: ID, include: boolean): void {
    const live = this.live.get(channelId);
    if (!live || !this.deps.seated(channelId, userId)) return;
    const { state } = live;
    const included = state.included.filter((id) => id !== userId);
    const leftOut = state.leftOut.filter((id) => id !== userId);
    (include ? included : leftOut).push(userId);
    live.state = { ...state, included, leftOut };
    this.deps.tell(channelId, live.state);
  }

  joined(channelId: ID, userId: ID): void {
    const live = this.live.get(channelId);
    live?.joined.add(userId);
    live?.left.delete(userId);
  }

  left(channelId: ID, userId: ID, roomEmpty: boolean): void {
    const live = this.live.get(channelId);
    if (!live) return;
    live.left.set(userId, Date.now());
    if (roomEmpty) void this.end(channelId);
  }

  snapshot(canSee: (channelId: ID) => boolean): HuddleNotes[] {
    return [...this.live.values()]
      .filter((live) => canSee(live.state.channelId))
      .map((live) => live.state);
  }

  /**
   * The notes a piece of this person's voice goes in, if any: they chose
   * Include me, and are in the call, or began the piece before they left it
   * or the notes ended, a moment ago.
   */
  accepts(channelId: ID, userId: ID, startedAt = Number.POSITIVE_INFINITY): Live | null {
    const grace = this.deps.graceMs ?? NOTES_GRACE_MS;
    const takes = (notes: Live, until: number | null) => {
      if (!notes.state.included.includes(userId)) return false;
      const leftAt = notes.left.get(userId);
      if (leftAt === undefined && until === null) return this.deps.seated(channelId, userId);
      const by = Math.min(leftAt ?? Infinity, until ?? Infinity);
      return startedAt < by && Date.now() - by <= grace;
    };
    const live = this.live.get(channelId);
    if (live && takes(live, null)) return live;
    for (const notes of this.closing)
      if (notes.state.channelId === channelId && takes(notes, notes.endedAt)) return notes;
    return null;
  }

  /**
   * Writes down a piece of someone's own microphone. Refused unless they are
   * in the call and chose Include me; the audio is not kept either way.
   */
  async accept(
    channelId: ID,
    userId: ID,
    audio: { bytes: Buffer; mime: string; startedAt: number },
  ): Promise<void> {
    const live = this.accepts(channelId, userId, audio.startedAt);
    if (!live)
      throw new HttpError(
        403,
        "notes_not_included",
        "Your voice is not being taken for notes in this call.",
      );
    const work = this.deps.transcribe(live.setup, { bytes: audio.bytes, mime: audio.mime }).then(
      (text) => {
        if (text) live.lines.push({ userId, at: audio.startedAt, text });
      },
      (err: unknown) => {
        // Only words meant for people are kept for the notes.
        const why = err instanceof HttpError ? err.message : "Something went wrong here.";
        live.failed.delete(userId);
        live.failed.set(userId, why);
        throw err;
      },
    );
    live.pending.add(work);
    try {
      await work;
    } finally {
      live.pending.delete(work);
    }
  }

  private async end(channelId: ID): Promise<void> {
    const live = this.live.get(channelId);
    if (!live) return;
    this.live.delete(channelId);
    live.endedAt = Date.now();
    this.closing.add(live);
    this.deps.tell(channelId, null);
    // The last pieces, begun before the end, on their way.
    await new Promise<void>((resolve) =>
      setTimeout(resolve, this.deps.graceMs ?? NOTES_GRACE_MS).unref?.(),
    );
    this.closing.delete(live);
    // A piece still being written down goes in; one that failed is left out, and the notes say so.
    await Promise.allSettled([...live.pending]);
    await this.deps.finish({
      state: live.state,
      setup: live.setup,
      joined: [...live.joined],
      lines: [...live.lines].sort((a, b) => a.at - b.at),
      failed: live.failed,
    });
  }
}
