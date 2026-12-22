import { useWorkspace, useClient } from "../context.js";

/** The notes the open call is taking, if it is taking any (K30b). */
export function useCallNotes() {
  return useWorkspace((s) => (s.huddle ? s.huddleNotes[s.huddle.channelId] : undefined));
}

/** "Notes" beside where the call is, while it takes notes, so nobody misses it. */
export function NotesBadge({ channelId }: { channelId: string }) {
  const on = useWorkspace((s) => !!s.huddleNotes[channelId]);
  if (!on) return null;
  return (
    <span
      title="Notes are being taken in this call"
      className="flex shrink-0 items-center gap-1 rounded-md bg-ink/[0.08] px-1.5 py-0.5 text-[11px] font-semibold text-ink-dim"
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-alert" />
      Notes
    </span>
  );
}

/**
 * Asks everyone in a call taking notes whether their voice goes in, and
 * keeps asking until they say: nothing they say is sent before Include me.
 * Someone who joins later sees it too. Both answers look the same, so the
 * banner does not lean either way, and either can be changed later.
 */
export function NotesConsent({ inCall }: { inCall: boolean }) {
  const client = useClient();
  const notes = useCallNotes();
  const selfId = useWorkspace((s) => s.self?.id);
  if (!notes || !selfId) return null;
  const included = notes.included.includes(selfId);
  const leftOut = notes.leftOut.includes(selfId);
  const text = included
    ? `Notes are being taken with your voice, which is sent to ${notes.host} to write them.`
    : leftOut
      ? "Notes are being taken without your voice."
      : `Notes are being taken. Your voice is sent to ${notes.host} to write them.`;
  const button = "shrink-0 rounded-lg border border-current px-2 py-1 font-medium";
  return (
    <div
      role="group"
      aria-label="Call notes"
      className={`flex basis-full flex-wrap items-center gap-3 text-xs ${
        inCall
          ? "justify-center rounded-lg bg-black/60 px-3 py-2 text-white"
          : "justify-end text-ink-dim"
      }`}
    >
      <p role="status">{text}</p>
      {!included && (
        <button type="button" className={button} onClick={() => client.calls.chooseNotes(true)}>
          Include me
        </button>
      )}
      {!leftOut && (
        <button type="button" className={button} onClick={() => client.calls.chooseNotes(false)}>
          Leave out my voice
        </button>
      )}
    </div>
  );
}
