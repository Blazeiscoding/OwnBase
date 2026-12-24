import type { ID } from "@ownbase/protocol";
import { useClient, useWorkspace } from "../context.js";
import { channelTitle } from "../lib/format.js";

/** What search calls a conversation: a channel by its name, any other by its people. */
export function useConversationName(): (id: ID) => string {
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const selfId = useClient().state.self?.id ?? "";
  return (id) => {
    const channel = channels[id];
    if (!channel) return "Unavailable conversation";
    return channel.name ? `#${channel.name}` : channelTitle(channel, users, selfId);
  };
}
