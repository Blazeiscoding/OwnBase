import type { ApiError } from "@ownbase/client-core";
import type { Message } from "@ownbase/protocol";
import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { useToast } from "./Toast.js";

/**
 * What one press puts on a message and another takes off. These toggles are
 * optimistic and undo themselves when the server refuses. The row that started
 * one is hover-only and may be gone by the time the refusal arrives, so the
 * notice carries the news and the second attempt.
 */
export function useMessageToggles(message: Message, saved: boolean, threadMuted: boolean) {
  const client = useClient();
  const toast = useToast();

  function reportRefusal(failure: string, run: () => Promise<ApiError | null>) {
    void run().then((error) => {
      if (!error) return;
      toast({
        message: failureText(failure, error),
        action: { label: "Try again", run: () => reportRefusal(failure, run) },
      });
    });
  }

  return {
    react(emoji: string) {
      reportRefusal("That reaction did not go through.", () =>
        client.messages.toggleReaction(message, emoji),
      );
    },
    toggleSaved() {
      // Trying again repeats this intent, whatever the state is by then.
      const save = !saved;
      reportRefusal(
        save ? "Could not save that for later." : "Could not remove that from Saved.",
        () => client.messages.toggleSaved(message.id, save),
      );
    },
    togglePin() {
      reportRefusal(
        message.pinned ? "Could not unpin that message." : "Could not pin that message.",
        () => client.messages.togglePin(message),
      );
    },
    toggleThreadMute() {
      reportRefusal(
        threadMuted ? "Could not unmute that thread." : "Could not mute that thread.",
        () => client.readMarks.setThreadMute(message.id, !threadMuted),
      );
    },
  };
}
