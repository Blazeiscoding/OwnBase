import { useMemo } from "react";
import { isDirect, type ID } from "@ownbase/protocol";
import { isUnread, type WorkspaceState } from "@ownbase/client-core";
import { useSettledWorkspace, useWorkspace } from "../context.js";
import { useNavigationState } from "../lib/navigation.js";
import { sidebarGroups, type SidebarGroups } from "../lib/sidebarLayout.js";

/** The sidebar's conversations in their groups, and which this account is in, has not read, or has a draft in. */
export interface SidebarConversations extends SidebarGroups {
  members: Set<ID>;
  unread: Set<ID>;
  drafts: Set<ID>;
}

/**
 * A message, a read and a draft change whole maps of the store, each time.
 * The sidebar takes only what its rows show from them, as strings that stay
 * equal while that does, so a message elsewhere redraws the row it lands in
 * and not the sidebar with every row (O21). Presence is read by each
 * conversation's own mark (DmMark).
 */
export function useSidebarConversations(): SidebarConversations {
  const activeChannelId = useNavigationState((s) => s.channelId);
  const channels = useWorkspace((s) => s.channels);
  const memberKey = useWorkspace((s) => Object.keys(s.memberships).join(KEY_SEP));
  const unreadKey = useSettledWorkspace((s) => unreadIds(s).join(KEY_SEP));
  // Only direct messages are ordered, and closed, by their latest message.
  const dmSeqKey = useWorkspace((s) => directSeqs(s).join(KEY_SEP));
  const draftKey = useWorkspace((s) => draftIds(s.drafts).join(KEY_SEP));
  const users = useWorkspace((s) => s.users);
  const self = useWorkspace((s) => s.self);
  const prefs = useWorkspace((s) => s.prefs);
  const sections = useWorkspace((s) => s.sidebarSections);
  const mentionCounts = useWorkspace((s) => s.mentionCounts);
  const blocked = useWorkspace((s) => s.blocked);

  const members = useMemo(() => new Set(splitKey(memberKey)), [memberKey]);
  const unread = useMemo(() => new Set(splitKey(unreadKey)), [unreadKey]);
  const drafts = useMemo(() => new Set(splitKey(draftKey)), [draftKey]);
  const groups = useMemo(() => {
    // What sidebarGroups reads of the reads and messages: whether this account
    // is in a conversation, and the latest message of each direct one.
    const memberships: Record<ID, number> = {};
    for (const id of members) memberships[id] = 0;
    const channelLastSeq: Record<ID, number> = {};
    for (const entry of splitKey(dmSeqKey)) {
      const at = entry.lastIndexOf("@");
      channelLastSeq[entry.slice(0, at)] = Number(entry.slice(at + 1));
    }
    return sidebarGroups(
      {
        channels,
        memberships,
        channelLastSeq,
        prefs,
        users,
        self,
        sidebarSections: sections,
        blocked,
        mentionCounts,
      },
      activeChannelId,
    );
  }, [
    channels,
    members,
    dmSeqKey,
    prefs,
    users,
    self,
    sections,
    blocked,
    mentionCounts,
    activeChannelId,
  ]);
  return { ...groups, members, unread, drafts };
}

/** Joins the ids a sidebar key is made of; no id holds it. */
const KEY_SEP = "\n";

function splitKey(key: string): string[] {
  return key ? key.split(KEY_SEP) : [];
}

/** The conversations with messages this account has not read, in the store's order. */
function unreadIds(s: WorkspaceState): ID[] {
  return Object.keys(s.memberships).filter((id) => isUnread(s, id));
}

/** Each direct conversation's latest message, as `id@seq`. */
function directSeqs(s: WorkspaceState): string[] {
  const out: string[] = [];
  for (const id of Object.keys(s.memberships)) {
    const ch = s.channels[id];
    if (ch && isDirect(ch.type)) out.push(`${id}@${s.channelLastSeq[id] ?? 0}`);
  }
  return out;
}

/** The drafts that hold words, by key: a conversation's own is its id. */
function draftIds(drafts: Record<string, string>): string[] {
  return Object.keys(drafts).filter((key) => !!drafts[key]);
}
