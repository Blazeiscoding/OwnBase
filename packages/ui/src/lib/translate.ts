import type { Message } from "@ownbase/protocol";
import type { WorkspaceClient } from "@ownbase/client-core";
// Its own entry, so AI is fetched the first time someone translates.
import { aiFor } from "@ownbase/client-core/ai";
import { setTranslation, translationOf } from "./ai.js";

/**
 * Shows a message in the reader's language (K30), asking the workspace's AI
 * the first time. Show original pressed while it is asked wins.
 */
export async function translate(client: WorkspaceClient, message: Message): Promise<void> {
  const of = message.text;
  setTranslation(message.id, { kind: "asking", of });
  const answer = await aiFor(client).translate(message.id, message.editedAt ?? 0);
  const now = translationOf(message.id);
  if (now?.kind !== "asking" || now.of !== of) return;
  setTranslation(
    message.id,
    "text" in answer
      ? { kind: "done", of, text: answer.text }
      : { kind: "failed", of, problem: answer.problem },
  );
}
