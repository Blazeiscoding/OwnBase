import {
  AI_NOTES_CHUNK_MAX_BYTES,
  endpoints,
  type FileMeta,
  type ID,
  type User,
} from "@ownbase/protocol";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import type { HuddleRooms } from "../huddles/rooms.js";
import type { Posting } from "../messages/posting.js";
import { ModelProblem, askModel, transcribe } from "./client.js";
import type { NotesSetup } from "./feature.js";
import { CallNotes, type FinishedNotes } from "./notes.js";
import { notesTurns } from "./prompts.js";

/** The most the model writes for a call's notes. */
const NOTES_TOKENS = 1200;

/** `[12:04]`: how far into the notes a piece began. */
function offset(from: number, at: number): string {
  const seconds = Math.max(0, Math.round((at - from) / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours > 0 ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
}

/**
 * Call notes (K30b): the notes themselves live in `CallNotes`; this is where
 * a piece of someone's voice comes in over HTTP and where finished notes are
 * written up and posted in the call's conversation, from the workspace's own
 * account, with the transcript as a text file.
 */
export function registerCallNotes(
  ctx: ServerContext,
  deps: {
    setup: () => NotesSetup | null;
    rooms: HuddleRooms;
    posting: Posting;
    keepFile: (input: {
      channelId: ID;
      userId: ID;
      name: string;
      mime: string;
      bytes: Buffer;
    }) => Promise<FileMeta | null>;
    account: () => User;
  },
) {
  const { store, gateway, route, log, lifecycle } = ctx;
  const allowPrivate = !ctx.opts.refusePrivateAddresses;
  const name = (id: ID) => store.people.get(id)?.displayName ?? "Someone";

  const writeUp = async (done: FinishedNotes): Promise<void> => {
    const { state, setup } = done;
    const channel = store.channels.get(state.channelId);
    if (!channel) return;
    // Only the words of people who chose Include me and kept to it.
    const lines = done.lines.filter((line) => state.included.includes(line.userId));
    const voices = state.included.filter((id) => lines.some((line) => line.userId === id));
    const others = done.joined.filter((id) => !voices.includes(id));
    const transcript = lines
      .map((line) => `[${offset(state.startedAt, line.at)}] ${name(line.userId)}: ${line.text}`)
      .join("\n");

    // The latest reason a piece was lost, of those who kept to Include me.
    const problem = [...done.failed].findLast(([id]) => state.included.includes(id))?.[1];

    let summary: string;
    if (!transcript)
      summary = problem
        ? `The voices could not be written down. ${problem}`
        : "Nobody's voice was included, so there was nothing to write down.";
    else {
      try {
        summary = await askModel(
          setup.chat,
          notesTurns({
            where: channel.name ? `#${channel.name}` : "a direct message",
            transcript,
          }),
          { maxTokens: NOTES_TOKENS, signal: lifecycle.signal, allowPrivate },
        );
      } catch (err) {
        if (!(err instanceof ModelProblem)) throw err;
        log.warn({ problem: err.message }, "call notes could not be summarised");
        summary = `The summary could not be written: ${err.message} The transcript is attached.`;
      }
      if (problem) summary += `\n\nSome of what was said is missing. ${problem}`;
    }
    const people = [
      voices.length > 0 ? `In these notes: ${voices.map(name).join(", ")}.` : "",
      others.length > 0 ? `Also joined: ${others.map(name).join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");

    const sender = deps.account();
    const file = transcript
      ? await deps.keepFile({
          channelId: channel.id,
          userId: sender.id,
          name: "call-notes.txt",
          mime: "text/plain",
          bytes: Buffer.from(`${people}\n\n${transcript}\n`.replace(/^\n+/, ""), "utf8"),
        })
      : null;
    deps.posting.post({
      poster: { kind: "workspace", botUserId: sender.id },
      channelId: channel.id,
      text: `*Call notes*\n${summary}${people ? `\n\n_${people}_` : ""}`,
      threadRootId: null,
      nonce: null,
      fileIds: file ? [file.id] : [],
    });
  };

  const notes = new CallNotes({
    setup: deps.setup,
    seated: (channelId, userId) => deps.rooms.seated(channelId, userId),
    participants: (channelId) => deps.rooms.participants(channelId),
    tell: (channelId, state) =>
      gateway.tellChannel(channelId, { type: "huddle.notes", channelId, notes: state }),
    transcribe: async (setup, audio) => {
      try {
        return await transcribe(setup.transcription, audio, {
          signal: lifecycle.signal,
          allowPrivate,
        });
      } catch (err) {
        if (!(err instanceof ModelProblem)) throw err;
        log.warn({ problem: err.message }, "a piece of call notes could not be transcribed");
        throw new HttpError(502, "ai_failed", err.message);
      }
    },
    finish: async (done) => {
      try {
        await writeUp(done);
      } catch (err) {
        log.error({ err }, "call notes could not be posted");
      }
    },
  });
  deps.rooms.useNotes(notes);

  route(endpoints.notesAudio, async ({ user: me, params, body }) => {
    // Asked first, so audio from someone not included is never even decoded.
    if (!notes.accepts(params.id, me.id, body.startedAt))
      throw new HttpError(
        403,
        "notes_not_included",
        "Your voice is not being taken for notes in this call.",
      );
    const bytes = Buffer.from(body.audio, "base64");
    if (bytes.length > AI_NOTES_CHUNK_MAX_BYTES)
      throw new HttpError(413, "file_too_large", "That piece of audio is too long.");
    await notes.accept(params.id, me.id, { bytes, mime: body.mime, startedAt: body.startedAt });
    return { ok: true as const };
  });

  return notes;
}
