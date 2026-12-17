import { refusalReason, type ApiError } from "@ownbase/client-core";

/**
 * What did not happen, and why when that is known; `otherwise` when it is
 * not. Nothing for a change the person themselves chose not to confirm.
 */
export function failureText(failure: string, error: ApiError, otherwise?: string): string {
  if (error.code === "confirm_cancelled") return "";
  const why = refusalReason(error) ?? otherwise;
  return why ? `${failure} ${why}` : failure;
}
