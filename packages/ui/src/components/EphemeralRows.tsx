import type { ID } from "@ownbase/protocol";
import type { EphemeralMessage } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { Icon } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";

/**
 * A slash command's private answer. Marked plainly as unshared, because the
 * worst thing this could do is let someone think the channel saw it.
 */
export function EphemeralRow({ message, channelId }: { message: EphemeralMessage; channelId: ID }) {
  const client = useClient();
  const author = useWorkspace((s) => s.users[message.userId]);
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  return (
    <div className="group flex gap-4 py-1.5 pl-4 pr-12">
      <div className="w-10 shrink-0" />
      <div className="min-w-0 flex-1 rounded-lg border border-dashed border-edge bg-raised/60 px-3 py-2">
        <div className="mb-0.5 flex items-center gap-2">
          {author && <span className="text-[13px] font-semibold">{author.displayName}</span>}
          <span className="text-[12px] text-ink-faint">Only visible to you</span>
          <Tooltip label="Dismiss">
            <button
              onClick={() => client.commands.dismissEphemeral(channelId, message.id)}
              className="ml-auto rounded p-1 text-ink-faint opacity-0 transition-opacity hover:bg-ink/[0.05] hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
              aria-label="Dismiss"
            >
              <Icon name="close" size={14} />
            </button>
          </Tooltip>
        </div>
        <div className="bidi-text text-[15px] leading-relaxed text-ink-dim">
          <Mrkdwn text={message.text} users={users} channels={channels} />
        </div>
      </div>
    </div>
  );
}

/**
 * Says that older private answers here were cleared to stay within what the
 * app keeps (REV-04). Nothing of what they said is kept to show.
 */
export function DroppedEphemeralsNotice({ channelId, count }: { channelId: ID; count: number }) {
  const client = useClient();
  return (
    <div className="flex gap-4 py-1 pl-4 pr-12">
      <div className="w-10 shrink-0" />
      <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-[13px] text-ink-faint">
        <span className="font-medium">Only visible to you</span>
        <span>
          {count === 1
            ? "OwnBase cleared 1 older private answer here to make room."
            : `OwnBase cleared ${count} older private answers here to make room.`}
        </span>
        <button
          onClick={() => client.commands.dismissDroppedEphemerals(channelId)}
          className="ml-auto rounded px-2 py-0.5 text-xs text-copper hover:bg-ink/[0.05]"
          aria-label="Dismiss note about cleared answers"
        >
          Dismiss
        </button>
      </p>
    </div>
  );
}
