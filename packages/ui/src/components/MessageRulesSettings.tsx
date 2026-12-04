import { useEffect, useId, useRef, useState } from "react";
import {
  MESSAGE_RULE_MENTIONS_MAX,
  MESSAGE_RULE_WORD_MAX,
  MESSAGE_RULE_WORDS_MAX,
  type MessageRules,
  type WordAction,
} from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient } from "../context.js";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";
import { buttonClass } from "./Button.js";
import { Field, inputCls } from "./TextField.js";

/** The form as typed: the words one to a line, the limit as written. */
interface Draft {
  words: string;
  wordAction: WordAction;
  linksFromMembersOnly: boolean;
  limitMentions: boolean;
  maxMentions: string;
  appsFollowRules: boolean;
}

const DEFAULT_LIMIT = 5;

const draftOf = (rules: MessageRules): Draft => ({
  words: rules.words.join("\n"),
  wordAction: rules.wordAction,
  linksFromMembersOnly: rules.linksFromMembersOnly,
  limitMentions: rules.maxMentions !== null,
  maxMentions: String(rules.maxMentions ?? DEFAULT_LIMIT),
  appsFollowRules: rules.appsFollowRules,
});

const wordsOf = (typed: string): string[] =>
  typed
    .split("\n")
    .map((word) => word.trim())
    .filter(Boolean);

/** The rules the form asks for, or what to fix first. */
function rulesOf(draft: Draft): { rules: MessageRules } | { problem: string; field: Spot } {
  const words = wordsOf(draft.words);
  if (words.length > MESSAGE_RULE_WORDS_MAX)
    return {
      problem: `The list can hold ${MESSAGE_RULE_WORDS_MAX} words or phrases. Remove ${words.length - MESSAGE_RULE_WORDS_MAX}.`,
      field: "words",
    };
  const long = words.find((word) => word.length > MESSAGE_RULE_WORD_MAX);
  if (long)
    return {
      problem: `A word or phrase can be at most ${MESSAGE_RULE_WORD_MAX} characters. Shorten "${long.slice(0, 20)}…".`,
      field: "words",
    };
  const limit = Number(draft.maxMentions);
  if (
    draft.limitMentions &&
    (!Number.isInteger(limit) || limit < 1 || limit > MESSAGE_RULE_MENTIONS_MAX)
  )
    return {
      problem: `Choose a number from 1 to ${MESSAGE_RULE_MENTIONS_MAX}.`,
      field: "mentions",
    };
  return {
    rules: {
      words,
      wordAction: draft.wordAction,
      linksFromMembersOnly: draft.linksFromMembersOnly,
      maxMentions: draft.limitMentions ? limit : null,
      appsFollowRules: draft.appsFollowRules,
    },
  };
}

/** Where a problem is said: under the words, under the limit, or under the whole form. */
type Spot = "words" | "mentions" | "form";

const WORD_ACTIONS: { id: WordAction; label: string; hint: string }[] = [
  {
    id: "block",
    label: "Don't send it",
    hint: "The sender sees “Your message has a word this workspace does not allow.” Their message stays in the box.",
  },
  {
    id: "flag",
    label: "Send it and report it",
    hint: "It's sent, and shows in Reported messages as flagged by a message rule.",
  },
];

/**
 * Workspace settings, Message rules (K25): words the workspace does not
 * allow, links only from members, and how many people one message may
 * mention. The server checks every message and edit; this form only keeps them.
 */
export function MessageRulesSettings() {
  const client = useClient();
  const saved = useSaved();
  const id = useId();
  const [kept, setKept] = useState<MessageRules | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ field: Spot; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const wordsBox = useRef<HTMLTextAreaElement>(null);
  const limitBox = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    void client.admin.messageRules().then((answer) => {
      if (!alive.current) return;
      if (answer instanceof ApiError)
        setLoadProblem(
          failureText("The message rules could not be loaded.", answer, "Try again later."),
        );
      else {
        setKept(answer);
        setDraft(draftOf(answer));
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
  if (!kept || !draft) return <p className="text-sm text-ink-faint">Loading the message rules…</p>;

  const asked = rulesOf(draft);
  const dirty = "problem" in asked || JSON.stringify(asked.rules) !== JSON.stringify(kept);

  function change(next: Partial<Draft>) {
    setDraft((now) => (now ? { ...now, ...next } : now));
    setProblem(null);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !draft) return;
    const next = rulesOf(draft);
    if ("problem" in next) {
      setProblem({ field: next.field, text: next.problem });
      (next.field === "words" ? wordsBox : limitBox).current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    const answer = await client.admin.setMessageRules(next.rules);
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError) {
      setProblem({
        field: "form",
        text:
          answer.code === "admin_only"
            ? "Only the workspace's owner and admins can change the message rules."
            : failureText("The message rules were not saved.", answer, "Try again."),
      });
      return;
    }
    setKept(answer);
    setDraft(draftOf(answer));
    saved();
  }

  const radio = (chosen: boolean) =>
    `flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-copper ${
      chosen
        ? "border-ink/30 bg-ink/[0.04] text-ink"
        : "border-edge text-ink-dim hover:border-ink/20"
    }`;

  return (
    <section aria-labelledby={`${id}-title`}>
      <UnsavedGuard dirty={dirty && !busy} what="the message rules" />
      <h4 id={`${id}-title`} className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Message rules
      </h4>
      <p className="mb-5 text-sm text-ink-dim">
        Every message and edit is checked against these rules before it's sent. Owners and admins
        are not held to them. Each message a rule stops is counted in the audit history, without its
        words.
      </p>
      <form onSubmit={(event) => void save(event)} noValidate className="space-y-6">
        <Field
          label="Words not allowed"
          hint="One word or phrase per line. Each matches whole words in any case: “heck” matches “Heck!” but not “check”."
          error={problem?.field === "words" ? problem.text : null}
        >
          {(wiring) => (
            <textarea
              {...wiring}
              ref={wordsBox}
              dir="auto"
              rows={5}
              spellCheck={false}
              value={draft.words}
              onChange={(event) => change({ words: event.target.value })}
              className={`${inputCls} resize-y`}
            />
          )}
        </Field>
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">
            When a message has one of these words
          </legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {WORD_ACTIONS.map((action) => {
              const chosen = draft.wordAction === action.id;
              return (
                <label key={action.id} className={radio(chosen)}>
                  <input
                    type="radio"
                    name={`${id}-action`}
                    value={action.id}
                    checked={chosen}
                    aria-describedby={`${id}-${action.id}-hint`}
                    onChange={() => change({ wordAction: action.id })}
                    className="sr-only"
                  />
                  <span
                    aria-hidden="true"
                    className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${
                      chosen ? "border-copper" : "border-edge"
                    }`}
                  >
                    {chosen && <span className="fc-fill size-2 rounded-full bg-copper" />}
                  </span>
                  <span>
                    {action.label}
                    <span
                      id={`${id}-${action.id}-hint`}
                      className="mt-0.5 block text-[13px] text-ink-dim"
                    >
                      {action.hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.linksFromMembersOnly}
            onChange={(event) => change({ linksFromMembersOnly: event.target.checked })}
          />
          <span>
            Only members can send links
            <span className="block text-[13px] text-ink-dim">
              A guest's message with a link in it isn't sent.
            </span>
          </span>
        </label>
        <div>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              className="mt-1"
              checked={draft.limitMentions}
              onChange={(event) => change({ limitMentions: event.target.checked })}
            />
            <span>
              Limit mentions in one message
              <span className="block text-[13px] text-ink-dim">
                Each person and group counts once. A message with more isn't sent.
              </span>
            </span>
          </label>
          {draft.limitMentions && (
            <Field
              className="mt-2 ml-6 max-w-48"
              label="Most mentions in one message"
              error={problem?.field === "mentions" ? problem.text : null}
            >
              {(wiring) => (
                <input
                  {...wiring}
                  ref={limitBox}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MESSAGE_RULE_MENTIONS_MAX}
                  value={draft.maxMentions}
                  onChange={(event) => change({ maxMentions: event.target.value })}
                  className={inputCls}
                />
              )}
            </Field>
          )}
        </div>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.appsFollowRules}
            onChange={(event) => change({ appsFollowRules: event.target.checked })}
          />
          <span>
            Check messages from apps too
            <span className="block text-[13px] text-ink-dim">
              Off, apps and their webhooks post without these checks.
            </span>
          </span>
        </label>
        {problem?.field === "form" && (
          <p role="alert" className="text-sm text-alert">
            {problem.text}
          </p>
        )}
        <button type="submit" aria-disabled={busy || undefined} className={buttonClass("primary")}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </section>
  );
}
