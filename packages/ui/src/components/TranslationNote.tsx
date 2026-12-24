import type { ID } from "@ownbase/protocol";
import { showOriginal, type ShownTranslation } from "../lib/ai.js";
import { Icon } from "./Icon.js";

/** Says a message shows translated, or how asking for that went. */
export function TranslationNote({
  messageId,
  translation,
}: {
  messageId: ID;
  translation: ShownTranslation;
}) {
  return (
    <p
      role={translation.kind === "done" ? undefined : "status"}
      className={`mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] ${
        translation.kind === "failed" ? "text-alert" : "text-ink-faint"
      }`}
    >
      <Icon name="translate" size={12} />
      {translation.kind === "asking"
        ? "Translating…"
        : translation.kind === "failed"
          ? translation.problem
          : "Translated by the workspace's AI."}
      <button
        type="button"
        className="font-medium text-ink-dim underline-offset-2 hover:text-ink hover:underline"
        onClick={() => showOriginal(messageId)}
      >
        Show original
      </button>
    </p>
  );
}
