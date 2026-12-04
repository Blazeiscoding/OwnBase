import type { HuddleNotes, ID } from "@ownbase/protocol";
import { HttpError } from "../httpError.js";
import type { NotesSetup } from "./feature.js";

/** One piece of what someone said, written down. */
export interface NotesLine {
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
}

interface Live {
  state: HuddleNotes;
  setup: NotesSetup;
  joined: Set<ID>;
  lines: NotesLine[];
  /** Pieces still being written down, which the write-up waits for. */
  pending: Set<Promise<void>>;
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
        pending: new Set(),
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
    this.live.get(channelId)?.joined.add(userId);
  }

  left(channelId: ID, _userId: ID, roomEmpty: boolean): void {
    if (roomEmpty && this.live.has(channelId)) void this.end(channelId);
  }

  snapshot(canSee: (channelId: ID) => boolean): HuddleNotes[] {
    return [...this.live.values()]
      .filter((live) => canSee(live.state.channelId))
      .map((live) => live.state);
  }

  /** Whether this person's voice may be taken now: notes on, them in the call, and Include me chosen. */
  accepts(channelId: ID, userId: ID): boolean {
    const live = this.live.get(channelId);
    return !!live && this.deps.seated(channelId, userId) && live.state.included.includes(userId);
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
    const live = this.live.get(channelId);
    if (!live || !this.accepts(channelId, userId))
      throw new HttpError(
        403,
        "notes_not_included",
        "Your voice is not being taken for notes in this call.",
      );
    const work = this.deps
      .transcribe(live.setup, { bytes: audio.bytes, mime: audio.mime })
      .then((text) => {
        if (text) live.lines.push({ userId, at: audio.startedAt, text });
      });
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
    this.deps.tell(channelId, null);
    // A piece still being written down goes in; one that failed is left out.
    await Promise.allSettled([...live.pending]);
    await this.deps.finish({
      state: live.state,
      setup: live.setup,
      joined: [...live.joined],
      lines: [...live.lines].sort((a, b) => a.at - b.at),
    });
  }
}
