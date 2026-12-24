import { isDirect, type ID } from "@ownbase/protocol";
import { isUnread } from "@ownbase/client-core";
import { useClient } from "../context.js";
import {
  closeItem,
  copyLinkItem,
  moveItems,
  muteItem,
  starItem,
  type Conversation,
} from "../lib/conversationChoices.js";
import { sectionOf } from "../lib/sidebarLayout.js";
import type { MenuItem } from "./Menu.js";
import { useShareableServer } from "./ShareableServer.js";
import { useToast } from "./Toast.js";

/**
 * A row's own menu: Mark as read, Star or Unstar, Mute or Unmute (named by
 * what they do now), Copy link. Made as the menu opens, not for every row
 * each time the sidebar draws, so it reads the store then rather than
 * watching it.
 */
export function useRowMenu(on: {
  /** The conversation goes into a section yet to be named. */
  newSection: (id: ID) => void;
  /** It is about to go to another place in the sidebar. */
  moved: (id: ID, place: string) => void;
}): (id: ID, label: string) => MenuItem[] {
  const client = useClient();
  const toast = useToast();
  const shareable = useShareableServer();
  /** Where this conversation's latest message is. */
  const lastSeq = (id: ID) => client.state.channelLastSeq[id] ?? 0;

  return (id, label) => {
    const state = client.state;
    const ch = state.channels[id];
    if (!ch) return [];
    const prefs = state.prefs[id];
    const conversation: Conversation = {
      id,
      noun: isDirect(ch.type) ? "conversation" : "channel",
    };
    const items: MenuItem[] = [];
    // Read without opening it, as Slack's row menu does.
    if (isUnread(state, id) || (state.mentionCounts[id] ?? 0) > 0)
      items.push({
        id: "read",
        label: "Mark as read",
        icon: "check",
        onSelect: () => client.readMarks.markRead(id, lastSeq(id), { explicit: true }),
      });
    const isStarred = prefs?.starred === true;
    const home = isDirect(ch.type) ? "dms" : "channels";
    const star = starItem(client, toast, conversation, isStarred);
    items.push({
      ...star,
      onSelect: () => {
        on.moved(id, isStarred ? home : "starred");
        star.onSelect();
      },
    });
    items.push(
      ...moveItems(
        client,
        toast,
        conversation,
        state.sidebarSections,
        sectionOf(state, id),
        () => on.newSection(id),
        (to) => on.moved(id, to ? `section:${to}` : home),
      ),
    );
    items.push({
      ...muteItem(client, toast, conversation, prefs?.muted ?? false),
      section: true,
    });
    items.push(copyLinkItem(toast, shareable.serverUrl, conversation));
    if (isDirect(ch.type) && prefs) items.push(closeItem(client, toast, id, lastSeq(id), label));
    return items;
  };
}
