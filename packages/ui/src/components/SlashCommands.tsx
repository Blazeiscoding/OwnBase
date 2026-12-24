import { useEffect, useMemo } from "react";
import type React from "react";
import { offeredCommands } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import { useListbox } from "../lib/useListbox.js";

interface Options {
  text: string;
  /** Whether the box writes to a channel, where some commands only work. */
  room: boolean;
  guest: boolean;
  /** Puts the chosen command in the box: the text and where the caret goes. */
  apply: (next: string, caret: number) => void;
}

/** The commands a composer offers while a message starts with `/`. */
export function useSlashCommands({ text, room, guest, apply }: Options) {
  const commands = useWorkspace((s) => s.commands);
  /**
   * Commands are offered only while the first word is still being typed —
   * once there is an argument the list would just be in the way.
   */
  const candidates = useMemo(() => {
    const m = /^\/([a-zA-Z0-9_-]*)$/.exec(text);
    if (!m || guest) return [];
    const q = m[1]!.toLowerCase();
    return offeredCommands(commands, room).filter((c) => c.command.startsWith(q));
  }, [text, commands, guest, room]);
  const list = useListbox(candidates.length);
  const chooseCommand = list.choose;
  useEffect(() => chooseCommand(0), [candidates.length, chooseCommand]);

  function insert(command: string) {
    const next = `/${command} `;
    apply(next, next.length);
  }

  return {
    candidates,
    list,
    insert,
    /** Arrows move the choice and Tab takes it. Says whether it used the key. */
    keyDown(e: React.KeyboardEvent): boolean {
      if (candidates.length === 0) return false;
      if (list.move(e)) return true;
      if (e.key === "Tab") {
        e.preventDefault();
        insert(candidates[list.active]!.command);
        return true;
      }
      // Enter follows the send preference, rather than choosing a command.
      return false;
    },
  };
}

/** The commands offered, above the box. */
export function SlashCommandList({ slash }: { slash: ReturnType<typeof useSlashCommands> }) {
  const { candidates, list, insert } = slash;
  if (candidates.length === 0) return null;
  return (
    <ul
      {...list.listProps}
      aria-label="Commands"
      // Every command, scrolling past eight or so, so "/" shows what there is.
      className="surface-float absolute bottom-full left-5 right-5 z-10 mb-2 max-h-80 origin-bottom-left animate-menu-in overflow-y-auto rounded-xl p-1"
    >
      {candidates.map((c, i) => (
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- an option of a combobox: the field keeps focus and takes the keys (aria-activedescendant)
        <li
          key={c.command}
          {...list.optionProps(i)}
          onClick={() => insert(c.command)}
          className={`flex w-full cursor-pointer items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${
            i === list.active ? "bg-ink/[0.07]" : ""
          }`}
        >
          <span className="font-mono font-medium text-ink">/{c.command}</span>
          {c.usageHint && <span className="font-mono text-xs text-ink-faint">{c.usageHint}</span>}
          <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">{c.description}</span>
        </li>
      ))}
    </ul>
  );
}
