import { ApiError, refusalReason } from "@ownbase/client-core";

/**
 * What did not happen, and why when that is known; `otherwise` when it is
 * not. Nothing for a change the person themselves chose not to confirm.
 */
export function failureText(failure: string, error: Error, otherwise?: string): string {
  const refused = error instanceof ApiError ? error : null;
  if (refused?.code === "confirm_cancelled") return "";
  const why = (refused && refusalReason(refused)) ?? otherwise;
  return why ? `${failure} ${why}` : failure;
}
