import type { Setting } from "../core/settings.js";

/**
 * AI as kept (K30): off until an owner or admin turns it on with the address
 * of an OpenAI-compatible server and a model. The key, when that server needs
 * one, is kept here and never sent to any client.
 */
export interface StoredAi {
  enabled: boolean;
  address: string | null;
  model: string;
  key: string | null;
  summaries: boolean;
  translation: boolean;
  /** Where call notes are written down (K30b); null, no notes. */
  transcriptionAddress: string | null;
  transcriptionModel: string;
}

export const NO_AI: StoredAi = {
  enabled: false,
  address: null,
  model: "",
  key: null,
  summaries: true,
  translation: true,
  transcriptionAddress: null,
  transcriptionModel: "",
};

/** The `ai` row, read field by field: one it cannot read leaves AI off. */
export function readAi(row: string | null): StoredAi | null {
  if (row === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const p = parsed as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  const flag = (value: unknown, fallback: boolean) =>
    typeof value === "boolean" ? value : fallback;
  return {
    enabled: p.enabled === true,
    address: text(p.address),
    model: text(p.model) ?? "",
    key: text(p.key),
    summaries: flag(p.summaries, NO_AI.summaries),
    translation: flag(p.translation, NO_AI.translation),
    transcriptionAddress: text(p.transcriptionAddress),
    transcriptionModel: text(p.transcriptionModel) ?? "",
  };
}

/** The workspace setting that holds it, in the `meta` table's `ai` row. */
export const AI_SETTING: Setting<StoredAi> = {
  read: (row) => readAi(row("ai")),
  write: (ai) => [["ai", JSON.stringify(ai)]],
  fallback: NO_AI,
};
