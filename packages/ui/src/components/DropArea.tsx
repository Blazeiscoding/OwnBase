import { Icon } from "./Icon.js";

/** Laid over the conversation, or the thread, while files are dragged over it. */
export function DropArea({
  area,
  placeholder,
  guest,
  archived,
}: {
  area: DOMRect;
  /** The message box's own, which names where the files would go. */
  placeholder: string;
  guest: boolean;
  archived: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed z-40 animate-fade-in p-2"
      style={{
        top: area.top,
        left: area.left,
        width: area.width,
        height: area.height,
      }}
    >
      {/* A quiet dropzone: a dotted field, the file icon on a raised tile, two lines. */}
      <div className="drop-field flex size-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-ink-faint/50 bg-ground/90 backdrop-blur-sm">
        <span className="mb-2 flex size-12 items-center justify-center rounded-xl border border-edge bg-raised text-copper shadow-[var(--shadow-float)]">
          <Icon name="attach" size={22} />
        </span>
        <p className="text-[15px] font-semibold text-ink">
          {guest
            ? "Guests cannot attach files"
            : archived
              ? "This channel is archived"
              : `Drop to share in ${placeholder.startsWith("Message ") ? placeholder.slice(8) : "this thread"}`}
        </p>
        {!guest && !archived && (
          <p className="text-[13px] text-ink-dim">Up to 10 files in one message</p>
        )}
      </div>
    </div>
  );
}
