import type { RefObject } from "react";
import { pageLink, type Message } from "@ownbase/protocol";
import { writeClipboard } from "../lib/useCopy.js";
import { useShareableServer } from "./ShareableServer.js";
import { useToast } from "./Toast.js";

/** Copies a message's link, or its words as `row` shows them. */
export function useCopyMessage(message: Message, row: RefObject<HTMLElement | null>) {
  const shareable = useShareableServer();
  const toast = useToast();

  function copy(text: string, copied: string, failure: string) {
    // The menu has closed by now, so a notice says whether it worked.
    void writeClipboard(text).then((ok) =>
      toast(ok ? { message: copied, kind: "success" } : { message: failure }),
    );
  }
  return {
    copyLink() {
      // It opens anywhere: in a browser at the web client, and in place inside the app.
      const link = pageLink(shareable.serverUrl, {
        kind: "message",
        channelId: message.channelId,
        messageId: message.id,
      });
      copy(link, "Link copied.", "Could not copy the link.");
    },
    copyText() {
      const shown = row.current?.querySelector<HTMLElement>(".message-text");
      const text = shown?.innerText ?? shown?.textContent ?? "";
      copy(text, "Text copied.", "Could not copy the text.");
    },
  };
}
