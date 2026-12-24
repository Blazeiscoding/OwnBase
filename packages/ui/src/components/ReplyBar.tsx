import { useEffect } from "react";
import { useClient, useWorkspace } from "../context.js";
import { cancelReply, setReplyPing, useReplyTarget, type ReplyTarget } from "../lib/replyTarget.js";
import { Icon } from "./Icon.js";
import { useToast } from "./Toast.js";
import { Tooltip } from "./Tooltip.js";

/** The message a composer's next send answers in place, chosen with Reply, until it is deleted. */
export function useReply(draftKey: string): ReplyTarget | undefined {
  const client = useClient();
  const toast = useToast();
  const held = useReplyTarget(client, draftKey);
  // What was typed stays, to send as an ordinary message or change first.
  const gone = held?.deleted === true;
  useEffect(() => {
    if (!gone) return;
    cancelReply(client, draftKey);
    toast({ message: "The message you were replying to was deleted.", kind: "info" });
  }, [gone, client, draftKey, toast]);
  return gone ? undefined : held;
}

/** Whom the next send answers, above the words, and whether they are notified. */
export function ReplyBar({
  target,
  draftKey,
  onCancelled,
}: {
  target: ReplyTarget;
  draftKey: string;
  /** Cancelled from the bar, so focus goes back to the words. */
  onCancelled: () => void;
}) {
  const client = useClient();
  const selfId = useWorkspace((s) => s.self?.id);
  const replyName = useWorkspace((s) => s.users[target.message.userId]?.displayName ?? "unknown");
  return (
    <div className="flex items-center gap-2 border-b border-edge py-1 pl-4 pr-1.5 text-[13px] text-ink-dim">
      <Icon name="reply" size={14} className="shrink-0 text-ink-faint" />
      <span className="min-w-0 flex-1 truncate">
        Replying to <span className="font-semibold text-ink">{replyName}</span>
      </span>
      {target.message.userId !== selfId && (
        <Tooltip
          label={
            target.ping
              ? `${replyName} is notified. Click to reply without notifying them.`
              : `${replyName} is not notified. Click to notify them.`
          }
        >
          <button
            type="button"
            aria-pressed={target.ping}
            aria-label={`Notify ${replyName}`}
            onClick={() => setReplyPing(client, draftKey, !target.ping)}
            className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium transition-colors hover:bg-ink/[0.07] ${
              target.ping ? "text-copper" : "text-ink-faint"
            }`}
          >
            <Icon name="at" size={13} />
            {target.ping ? "On" : "Off"}
          </button>
        </Tooltip>
      )}
      <Tooltip label="Cancel reply" keys="Esc">
        <button
          type="button"
          aria-label="Cancel reply"
          onClick={() => {
            cancelReply(client, draftKey);
            onCancelled();
          }}
          className="touch-target flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
        >
          <Icon name="close" size={14} />
        </button>
      </Tooltip>
    </div>
  );
}
