import { useCallback, useRef, useState } from "react";
import { isDirect, type ChannelPrefs, type ID } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { moveConversation, starItem, type Conversation } from "../lib/conversationChoices.js";
import { sectionOf } from "../lib/sidebarLayout.js";
import { useToast } from "./Toast.js";

/** What a dragged conversation row carries. */
const DRAG_TYPE = "application/x-ownbase-conversation";

/**
 * Dragging a conversation's row to a section, Starred or back home (E8).
 * `onMoved` is told of a drop before it is saved.
 */
export function useConversationDrag(onMoved: (id: ID, place: string) => void) {
  const client = useClient();
  const toast = useToast();
  /** The conversation row being dragged, and the place it would land now. */
  const dragging = useRef<ID | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);

  const dragStart = useCallback((id: ID, event: React.DragEvent) => {
    dragging.current = id;
    event.dataTransfer.setData(DRAG_TYPE, id);
    event.dataTransfer.effectAllowed = "move";
  }, []);
  const dragEnd = useCallback(() => {
    dragging.current = null;
    setDropOn(null);
  }, []);

  /**
   * What landing a dragged conversation on a place does (E8): into a section,
   * Starred, or back to Channels or Direct messages; null where it is already,
   * or cannot go.
   */
  function dropPatch(place: string, id: ID): Partial<ChannelPrefs> | null {
    const state = client.state;
    const ch = state.channels[id];
    if (!ch) return null;
    const isStarred = state.prefs[id]?.starred === true;
    const now = sectionOf(state, id);
    if (place === "starred") return !isStarred ? { starred: true } : null;
    if (place === "channels" || place === "dms") {
      if (place !== (isDirect(ch.type) ? "dms" : "channels") || (!isStarred && !now)) return null;
      return { starred: false, sectionId: null };
    }
    const sectionId = place.slice("section:".length);
    return now === sectionId ? null : { starred: false, sectionId };
  }

  /** Makes a section header and its rows a place a dragged conversation can land. */
  function dropZone(place: string) {
    return {
      "data-drop-place": place,
      "data-drop-over": dropOn === place || undefined,
      onDragOver: (event: React.DragEvent) => {
        const id = dragging.current;
        if (!id || !dropPatch(place, id)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dropOn !== place) setDropOn(place);
      },
      onDragLeave: (event: React.DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropOn((now) => (now === place ? null : now));
      },
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        const id = event.dataTransfer.getData(DRAG_TYPE) || dragging.current;
        dragging.current = null;
        setDropOn(null);
        const patch = id ? dropPatch(place, id) : null;
        if (!id || !patch) return;
        onMoved(id, place);
        const conversation: Conversation = {
          id,
          noun: isDirect(client.state.channels[id]!.type) ? "conversation" : "channel",
        };
        if (patch.starred) {
          starItem(client, toast, conversation, false).onSelect();
        } else moveConversation(client, toast, conversation, patch.sectionId ?? null);
      },
      className: "rounded-lg transition-colors data-[drop-over]:bg-copper/[0.09]",
    };
  }

  return { dropOn, dropZone, dragStart, dragEnd };
}
