import { useEffect, useId, useRef, useState } from "react";
import { linkChannelNames, MESSAGE_TEXT_MAX, type WelcomeMessage } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";
import { useCurrentWorkspaceIcon } from "../lib/workspaceIcon.js";
import { buttonClass } from "./Button.js";
import { Field, inputCls } from "./TextField.js";
import { Mrkdwn } from "./Mrkdwn.js";
import { WorkspaceIcon } from "./WorkspaceIcon.js";

/** What went wrong saving, said under the form. */
function saveProblem(err: ApiError): string {
  if (err.code === "welcome_empty") return "Write the welcome message before turning it on.";
  if (err.code === "admin_only")
    return "Only the workspace's owner and admins can change the welcome message.";
  return failureText("The welcome message was not saved.", err, "Try again.");
}

/**
 * Workspace settings, Welcome (K26): the message the workspace sends each new
 * member as a direct message, on or off, with a preview of how it reads.
 * Off until an owner or admin turns it on; the words are kept while it is off.
 */
export function WelcomeSettings() {
  const client = useClient();
  const saved = useSaved();
  const id = useId();
  const users = useWorkspace((s) => s.users);
  const channels = useWorkspace((s) => s.channels);
  const workspaceName = useWorkspace((s) => s.workspaceName);
  const icon = useCurrentWorkspaceIcon();
  /** What the server holds, once read. */
  const [kept, setKept] = useState<WelcomeMessage | null>(null);
  const [draft, setDraft] = useState<WelcomeMessage>({ enabled: false, text: "" });
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void client.admin.welcomeMessage().then((answer) => {
      if (!alive.current) return;
      if (answer instanceof ApiError)
        setLoadProblem(
          failureText("The welcome message could not be loaded.", answer, "Try again later."),
        );
      else {
        setKept(answer);
        setDraft(answer);
      }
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
  if (!kept) return <p className="text-sm text-ink-faint">Loading the welcome message…</p>;

  const dirty = draft.enabled !== kept.enabled || draft.text.trim() !== kept.text;
  const shown = linkChannelNames(
    draft.text.trim(),
    Object.values(channels).filter((c) => c.type === "public" && !c.archived),
  );

  async function save(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    if (draft.enabled && !draft.text.trim()) {
      setProblem("Write the welcome message before turning it on.");
      box.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    const answer = await client.admin.setWelcomeMessage({ ...draft, text: draft.text.trim() });
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError) {
      setProblem(saveProblem(answer));
      return;
    }
    setKept(answer);
    setDraft(answer);
    saved();
  }

  return (
    <section aria-labelledby={`${id}-title`}>
      <UnsavedGuard dirty={dirty && !busy} what="the welcome message" />
      <h4 id={`${id}-title`} className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Welcome message
      </h4>
      <form onSubmit={(event) => void save(event)} noValidate className="space-y-4">
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.enabled}
            onChange={(event) => {
              setDraft({ ...draft, enabled: event.target.checked });
              setProblem(null);
            }}
          />
          <span>
            Send each new member a welcome message
            <span className="block text-[13px] text-ink-dim">
              It arrives as a direct message from {workspaceName} when their account is made. People
              added through single sign-on get it the first time they sign in. Guests don't get one.
            </span>
          </span>
        </label>
        <Field
          label="Message"
          hint="Format it as you would any message. Write #general to link a channel."
          error={problem}
        >
          {(wiring) => (
            <textarea
              {...wiring}
              ref={box}
              dir="auto"
              rows={5}
              maxLength={MESSAGE_TEXT_MAX}
              value={draft.text}
              placeholder={`Welcome to ${workspaceName}! Start in #general and say hello.`}
              onChange={(event) => {
                setDraft({ ...draft, text: event.target.value });
                setProblem(null);
              }}
              className={`${inputCls} resize-y`}
            />
          )}
        </Field>
        <div>
          <h5 className="mb-1.5 text-[13px] font-medium text-ink-dim">Preview</h5>
          <div
            aria-label="Welcome message preview"
            role="group"
            className="flex gap-3 rounded-lg border border-edge px-3 py-2.5"
          >
            <WorkspaceIcon
              name={workspaceName}
              src={icon}
              size={32}
              className="rounded-lg text-[13px]"
            />
            <div className="bidi-text min-w-0 flex-1 text-sm">
              <p className="font-semibold">{workspaceName}</p>
              {shown ? (
                <Mrkdwn text={shown} users={users} channels={channels} />
              ) : (
                <span className="text-ink-faint">Write a message to see how it reads.</span>
              )}
            </div>
          </div>
        </div>
        <button type="submit" aria-disabled={busy || undefined} className={buttonClass("primary")}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </section>
  );
}
