import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  EXPERIMENTAL_FEATURES,
  type ExperimentalFeature,
  type ExperimentalSettings as Settings,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";

/** What each experimental feature is called, and what turning it on means. */
const ABOUT: Record<ExperimentalFeature, { label: string; about: ReactNode }> = {
  fasterWrites: {
    label: "Faster database writes",
    about: (
      <>
        The database waits for the disk less often, so messages and other changes save faster, most
        of all when many arrive at once. If the computer running the workspace loses power or its
        system crashes, the most recent changes can be lost, such as the last few messages sent. The
        workspace itself is never damaged, and quitting the app or stopping the server the usual way
        loses nothing.
      </>
    ),
  },
};

/**
 * Workspace settings → Experimental, for the owner: features still being tried
 * out, each off until turned on, each saved the moment it is changed.
 */
export function ExperimentalSettings() {
  const client = useClient();
  const saved = useSaved();
  const [kept, setKept] = useState<Settings | null>(null);
  const [choosing, setChoosing] = useState<Partial<Settings>>({});
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  const request = useRef(0);

  useEffect(() => {
    alive.current = true;
    void client.admin.experimentalSettings().then((answer) => {
      if (!alive.current) return;
      if (answer instanceof ApiError)
        setLoadProblem(
          answer.code === "owner_only"
            ? "Only the workspace's owner can see the experimental features."
            : failureText(
                "The experimental features could not be loaded.",
                answer,
                "Try again later.",
              ),
        );
      else setKept(answer);
    });
    return () => {
      alive.current = false;
    };
  }, [client]);

  if (loadProblem)
    return (
      <p role="alert" className="text-sm text-alert">
        {loadProblem}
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
        Features still being tried out. Each is off until you turn it on, and a later version may
        change or remove it.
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
