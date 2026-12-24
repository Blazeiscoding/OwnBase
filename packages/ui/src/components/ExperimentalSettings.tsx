import { useRef, useState, type ReactNode } from "react";
import {
  EXPERIMENTAL_FEATURES,
  type ExperimentalFeature,
  type ExperimentalSettings as Settings,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";
import { useLoad } from "../lib/useLoad.js";
import { useAlive } from "../lib/useAlive.js";

/** What each experimental feature is called, and what turning it on means. */
const ABOUT: Record<ExperimentalFeature, { label: string; about: ReactNode }> = {
  fasterWrites: {
    label: "Faster database writes",
    about: <>Saves changes faster. A power cut or system crash can lose the last few changes.</>,
  },
};

/**
 * Workspace settings → Experimental, for the owner: features still being tried
 * out, each off until turned on, each saved the moment it is changed.
 */
export function ExperimentalSettings() {
  const client = useClient();
  const saved = useSaved();
  const [choosing, setChoosing] = useState<Partial<Settings>>({});
  const [error, setError] = useState<string | null>(null);
  const alive = useAlive();
  const request = useRef(0);

  const {
    value: kept,
    error: loadError,
    set: setKept,
  } = useLoad(() => client.admin.experimentalSettings(), [client]);

  if (loadError)
    return (
      <p role="alert" className="text-sm text-alert">
        {loadError instanceof ApiError && loadError.code === "owner_only"
          ? "Only the workspace's owner can see the experimental features."
          : failureText(
              "The experimental features could not be loaded.",
              loadError,
              "Try again later.",
            )}
      </p>
    );
  if (!kept) return <p className="text-sm text-ink-faint">Loading the experimental features…</p>;

  async function change(feature: ExperimentalFeature, on: boolean) {
    const ticket = ++request.current;
    setChoosing((now) => ({ ...now, [feature]: on }));
    setError(null);
    const answer = await client.admin.setExperimental({ [feature]: on });
    if (!alive.current || ticket !== request.current) return;
    setChoosing({});
    if (!(answer instanceof ApiError)) {
      setKept(answer);
      saved();
    } else
      setError(
        answer.code === "owner_only"
          ? "Only the workspace's owner can change the experimental features."
          : failureText("The experimental features were not changed.", answer, "Try again."),
      );
  }

  return (
    <section aria-labelledby="workspace-experimental-title">
      <h4 id="workspace-experimental-title" className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Experimental features
      </h4>
      <p className="mb-4 text-sm text-ink-dim">
        Off until you turn them on, and may change in a later version.
      </p>
      <div className="space-y-4">
        {EXPERIMENTAL_FEATURES.map((feature) => (
          <label key={feature} className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              className="mt-1"
              checked={choosing[feature] ?? kept[feature]}
              onChange={(event) => void change(feature, event.target.checked)}
            />
            <span>
              {ABOUT[feature].label}
              <span className="block text-[13px] text-ink-dim">{ABOUT[feature].about}</span>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}
