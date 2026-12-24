import type { ComponentProps } from "react";
import type { ID, Message, User } from "@ownbase/protocol";
import { CustomEmojiImage, customEmojiFor, useCustomEmoji } from "./CustomEmoji.js";
import { CountBadge, useChanges } from "./Motion.js";

/** The reactions under a message, each with who gave it; pressing one gives or takes back yours. */
export function MessageReactions({
  reactions,
  first,
  users,
  selfId,
  onReact,
}: {
  reactions: Message["reactions"];
  /** The emoji it had when the message was drawn; any other one pops in as it comes. */
  first: ReadonlySet<string>;
  users: Record<ID, User>;
  selfId: ID | undefined;
  onReact: (emoji: string) => void;
}) {
  return (
    <div role="group" aria-label="Reactions" className="mt-1.5 flex flex-wrap gap-1">
      {reactions.map((g) => {
        const reacted = selfId ? g.userIds.includes(selfId) : false;
        // "you" last, as people say it, and never your own name.
        const others = g.userIds
          .filter((id) => id !== selfId)
          .map((id) => users[id]?.displayName ?? "someone");
        const names = new Intl.ListFormat(undefined, { type: "conjunction" }).format(
          reacted ? [...others, "you"] : others,
        );
        const count = g.userIds.length;
        return (
          <ReactionChip
            key={g.emoji}
            emoji={g.emoji}
            count={count}
            reacted={reacted}
            fresh={!first.has(g.emoji)}
            title={names}
            aria-label={`${g.emoji} ${count} ${count === 1 ? "reaction" : "reactions"}, from ${names}`}
            onClick={() => onReact(g.emoji)}
          />
        );
      })}
    </div>
  );
}

/**
 * One reaction under a message. A new one pops in, its count rolls when it
 * changes, and the emoji gives under your press when you add yours.
 */
function ReactionChip({
  emoji,
  count,
  reacted,
  fresh,
  ...button
}: {
  emoji: string;
  count: number;
  reacted: boolean;
  /** Came after the message was drawn. */
  fresh: boolean;
} & ComponentProps<"button">) {
  const pressed = useChanges(reacted);
  const custom = useCustomEmoji();
  // A reaction of the form :name: shows that emoji's picture while it exists (J12).
  const known = customEmojiFor(custom, emoji);
  return (
    <button
      {...button}
      type="button"
      aria-pressed={reacted}
      className={`flex h-6 items-center gap-1.5 rounded-lg border px-1.5 text-[15px] transition-[color,background-color,border-color,scale] active:scale-95 ${
        reacted
          ? "border-copper/60 bg-copper/15"
          : "border-transparent bg-lifted hover:border-ink-faint/40"
      } ${fresh ? "animate-badge-in" : ""}`}
    >
      <span key={pressed} className={reacted && pressed ? "inline-block animate-press" : undefined}>
        {known ? <CustomEmojiImage emoji={known} /> : emoji}
      </span>
      <CountBadge
        count={count}
        className={`tabular text-[12px] font-medium ${reacted ? "text-copper" : "text-ink-dim"}`}
      />
    </button>
  );
}
