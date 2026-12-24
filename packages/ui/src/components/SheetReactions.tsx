import { Icon } from "./Icon.js";

/** The row a long press offers on a phone, where a thumb has room for more. */
const SHEET_REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "🙏"];

/** The reactions atop a message's touch menu, and the way to any other. */
export function SheetReactions({
  close,
  reacted,
  onReact,
  onMore,
}: {
  /** Puts the menu away, as choosing any of its items does. */
  close: () => void;
  reacted: (emoji: string) => boolean;
  onReact: (emoji: string) => void;
  onMore: () => void;
}) {
  return (
    <div className="flex items-center justify-between">
      {SHEET_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          aria-label={`React with ${emoji}`}
          aria-pressed={reacted(emoji)}
          onClick={() => {
            close();
            onReact(emoji);
          }}
          className="flex size-11 items-center justify-center rounded-full text-2xl transition-transform active:scale-90"
        >
          {emoji}
        </button>
      ))}
      <button
        type="button"
        aria-label="Add a reaction"
        onClick={() => {
          close();
          onMore();
        }}
        className="flex size-11 items-center justify-center rounded-full bg-ink/[0.06] text-ink-dim"
      >
        <Icon name="smile" size={20} />
      </button>
    </div>
  );
}
