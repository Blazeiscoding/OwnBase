import { useMemo, type ReactNode } from "react";
import {
  dueReminderCount,
  unreadRemovalCount,
  unreadThreadCount,
  waitsForAttention,
} from "@ownbase/client-core";
import { useSettledWorkspace, useWorkspace } from "../context.js";
import { runAction, type ActionContext } from "../lib/actions.js";
import { listDrafts } from "../lib/drafts.js";
import { useNavigationState } from "../lib/navigation.js";
import { Badge } from "./Badge.js";
import { Icon, type IconName } from "./Icon.js";

/** The sidebar's own places, above the conversations, each with what waits there. */
export function SidebarPlaces(props: {
  actions: ActionContext;
  /** Unread messages that name this user, in every conversation. */
  mentions: number;
}) {
  const { actions, mentions } = props;
  const openPanel = useNavigationState((s) => s.panel.kind);
  const unreadThreads = useWorkspace((s) => unreadThreadCount(s.threadFollows));
  const dueReminders = useWorkspace(dueReminderCount);
  const removals = useWorkspace(unreadRemovalCount);
  const unreadConversations = useSettledWorkspace(
    (s) => Object.keys(s.memberships).filter((id) => waitsForAttention(s, id, null)).length,
  );
  return (
    <ul className="mb-4 space-y-px">
      <li>
        <NavRow
          icon="activity"
          label="Activity"
          onClick={() => runAction(actions, "activity")}
          open={openPanel === "activity"}
        >
          {mentions + dueReminders + removals > 0 ? (
            <Badge
              label={wordList([
                mentions > 0 && "unread mentions",
                dueReminders > 0 && "due reminders",
                removals > 0 && "channels you were removed from",
              ])}
              count={mentions + dueReminders + removals}
            />
          ) : (
            <Badge tone="quiet" label="Unread conversations" count={unreadConversations} />
          )}
        </NavRow>
      </li>
      <li>
        <NavRow
          icon="thread"
          label="Threads"
          onClick={() => runAction(actions, "threads")}
          open={openPanel === "threads"}
        >
          <Badge tone="quiet" label="Threads with unread replies" count={unreadThreads} />
        </NavRow>
      </li>
      <li>
        <NavRow
          icon="bookmark"
          label="Saved"
          onClick={() => runAction(actions, "saved")}
          open={openPanel === "saved"}
        />
      </li>
      {/* Only while its panel is open, as Drafts: a row always there
          would cost a channel's place beside Getting started (UX-20).
          The palette, a conversation's menu and the address reach it. */}
      {openPanel === "files" && (
        <li>
          <NavRow
            icon="file"
            label="Files"
            onClick={() => runAction(actions, "files")}
            open={openPanel === "files"}
          />
        </li>
      )}
      <DraftsNavRow open={openPanel === "drafts"} onClick={() => runAction(actions, "drafts")} />
    </ul>
  );
}

/** "Unread mentions", "Unread mentions and due reminders", "A, b and c". */
function wordList(parts: (string | false)[]): string {
  const words = parts.filter((part): part is string => !!part);
  const joined =
    words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/**
 * Drafts, among the sidebar's own places, with its count. It alone watches
 * every saved draft, so a draft saved as someone types redraws this row only.
 * Shown while there are drafts outside the open conversation, or while its
 * panel is open: an empty row would cost a channel's place beside Getting
 * started (UX-20). The palette and the address reach the panel always.
 */
function DraftsNavRow(props: { open: boolean; onClick: () => void }) {
  const channels = useWorkspace((s) => s.channels);
  const activeChannelId = useNavigationState((s) => s.channelId);
  const drafts = useWorkspace((s) => s.drafts);
  const settled = useWorkspace((s) => s.status === "online");
  const { draftCount, draftsElsewhere } = useMemo(() => {
    const all = listDrafts(drafts, {}, channels, settled);
    return {
      draftCount: all.length,
      // What is being written in the open conversation is in front of its
      // writer; counted for the row's place, it slid every row below down
      // on the first letter typed.
      draftsElsewhere: all.filter((draft) => draft.place.channelId !== activeChannelId).length,
    };
  }, [drafts, channels, settled, activeChannelId]);
  if (draftsElsewhere === 0 && !props.open) return null;
  return (
    <li>
      <NavRow icon="edit" label="Drafts" onClick={props.onClick} open={props.open}>
        <Badge tone="quiet" label="Unsent drafts" count={draftCount} />
      </NavRow>
    </li>
  );
}

/** One of the sidebar's own places, above the channels. */
function NavRow(props: {
  icon: IconName;
  label: string;
  onClick: () => void;
  /** Its panel is open beside the conversation. */
  open?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      onClick={props.onClick}
      aria-current={props.open ? "true" : undefined}
      className={`flex h-[34px] w-full items-center gap-3 rounded-lg px-2 text-[15px] font-medium transition-colors ${
        props.open
          ? "channel-row-active text-ink"
          : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink-dim"
      }`}
    >
      <Icon name={props.icon} size={18} className={props.open ? "text-copper" : "text-ink-faint"} />
      <span className="min-w-0 flex-1 truncate text-left">{props.label}</span>
      {props.children}
    </button>
  );
}
