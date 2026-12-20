import type { Ref } from "react";
import { RECOVERY_CODE_MAX, TWO_STEP_CODE_MAX } from "@ownbase/protocol";
import type { ApiError, SecondProof } from "@ownbase/client-core";
import { TextField } from "./TextField.js";

/** What was typed in a `SecondStepField`, and whether it is a recovery code. */
export interface SecondStep {
  answer: string;
  recovery: boolean;
}

export const NO_SECOND_STEP: SecondStep = { answer: "", recovery: false };

/** What to send with the password, or null while nothing is typed. */
export function secondProofOf({ answer, recovery }: SecondStep): SecondProof | null {
  const typed = answer.trim();
  if (!typed) return null;
  return recovery ? { recoveryCode: typed } : { code: typed };
}

/** What to say when nothing is typed. */
export const secondStepMissing = ({ recovery }: SecondStep) =>
  recovery ? "Enter one of your recovery codes." : "Enter the code your app shows.";

/** What to say under the field when the workspace refused it, or null when the refusal was about something else. */
export function secondStepRefused(failed: ApiError, { recovery }: SecondStep): string | null {
  if (failed.code === "two_step_required")
    return "Enter the code your authenticator app shows, too.";
  if (failed.code !== "invalid_two_step_code") return null;
  return recovery
    ? "That recovery code is not right, or has been used."
    : "That code is not right. Enter the one your app shows now.";
}

/**
 * The second step an account with two-step sign-in gives with its password
 * when it shows again that it is its owner (S3): a code from its
 * authenticator app, or one of its recovery codes instead.
 */
export function SecondStepField({
  value,
  onChange,
  error,
  busy,
  ref,
}: {
  value: SecondStep;
  onChange: (next: SecondStep) => void;
  error?: string | null;
  busy?: boolean;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <div>
      <TextField
        key={value.recovery ? "recovery" : "code"}
        ref={ref}
        label={value.recovery ? "Recovery code" : "Code from your authenticator app"}
        inputMode={value.recovery ? "text" : "numeric"}
        autoComplete={value.recovery ? "off" : "one-time-code"}
        spellCheck={false}
        autoCapitalize="none"
        maxLength={value.recovery ? RECOVERY_CODE_MAX : TWO_STEP_CODE_MAX}
        inputClassName="font-mono tracking-widest"
        value={value.answer}
        error={error}
        readOnly={busy}
        onChange={(event) => onChange({ ...value, answer: event.target.value })}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => onChange({ answer: "", recovery: !value.recovery })}
        className="mt-1.5 text-[12px] text-ink-dim underline-offset-2 transition-colors hover:text-ink hover:underline"
      >
        {value.recovery ? "Use a code from your app instead" : "Use a recovery code instead"}
      </button>
    </div>
  );
}
