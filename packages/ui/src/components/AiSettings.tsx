import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AI_ADDRESS_MAX,
  AI_KEY_MAX,
  AI_MODEL_MAX,
  type AiSettings as Settings,
  type AiTestResult,
} from "@ownbase/protocol";
import { ApiError, refusalReason } from "@ownbase/client-core";
// Its own entry, so AI is fetched with this window, not the first download.
import { aiFor } from "@ownbase/client-core/ai";
import { useClient } from "../context.js";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";
import { buttonClass } from "./Button.js";
import { Field, inputCls } from "./TextField.js";

/** What happens to the kept key on Save. */
type KeyChange = { kind: "keep" } | { kind: "replace"; value: string } | { kind: "remove" };

/** The server an address points at, as the line under it names it. */
export function hostOf(address: string): string | null {
  try {
    const url = new URL(address.trim());
    return /^https?:$/.test(url.protocol) && url.host ? url.host : null;
  } catch {
    return null;
  }
}

/** What went wrong saving, said under the form. */
function saveProblem(err: ApiError): string {
  if (err.code === "admin_only")
    return "Only the workspace's owner and admins can change the AI settings.";
  return refusalReason(err) ?? failureText("The AI settings were not saved.", err, "Try again.");
}

function Choice(props: {
  type: "radio" | "checkbox";
  name?: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  about: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-ink">
      <input
        type={props.type}
        name={props.name}
        className="mt-1"
        checked={props.checked}
        onChange={props.onChange}
      />
      <span>
        {props.label}
        <span className="block text-[13px] text-ink-dim">{props.about}</span>
      </span>
    </label>
  );
}

/**
 * Workspace settings → AI (K30): the workspace's own model, which summarises
 * and translates for each person who asks. Off until someone turns it on and
 * gives an OpenAI-compatible address and a model. A key, if the server needs
 * one, stays on this server; this shows only whether one is kept, with
 * Replace and Remove. Test sends the model one tiny request and shows its
 * reply, or why there was none.
 */
export function AiSettings() {
  const client = useClient();
  const saved = useSaved();
  const id = useId();
  const [kept, setKept] = useState<Settings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [address, setAddress] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState<KeyChange>({ kind: "keep" });
  const [summaries, setSummaries] = useState(true);
  const [translation, setTranslation] = useState(true);
  const [heard, setHeard] = useState("");
  const [heardModel, setHeardModel] = useState("");
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tested, setTested] = useState<AiTestResult | "testing" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const keyInput = useRef<HTMLInputElement>(null);

  function show(settings: Settings) {
    setKept(settings);
    setEnabled(settings.enabled);
    setAddress(settings.address ?? "");
    setModel(settings.model);
    setSummaries(settings.summaries);
    setTranslation(settings.translation);
    setHeard(settings.transcriptionAddress ?? "");
    setHeardModel(settings.transcriptionModel);
    setKey({ kind: "keep" });
  }

  useEffect(() => {
    alive.current = true;
    void aiFor(client)
      .settings()
      .then((answer) => {
        if (!alive.current) return;
        if (answer instanceof ApiError)
          setLoadProblem(
            failureText("The AI settings could not be loaded.", answer, "Try again later."),
          );
        else show(answer);
      });
    return () => {
      alive.current = false;
    };
  }, [client]);

  useEffect(() => {
    if (key.kind === "replace" && key.value === "") keyInput.current?.focus();
  }, [key]);

  if (loadProblem)
    return (
      <p role="alert" className="text-sm text-alert">
        {loadProblem}
      </p>
    );
  if (!kept) return <p className="text-sm text-ink-faint">Loading the AI settings…</p>;

  const newKey = key.kind === "replace" ? key.value.trim() : "";
  const dirty =
    enabled !== kept.enabled ||
    address.trim() !== (kept.address ?? "") ||
    model.trim() !== kept.model ||
    summaries !== kept.summaries ||
    translation !== kept.translation ||
    heard.trim() !== (kept.transcriptionAddress ?? "") ||
    heardModel.trim() !== kept.transcriptionModel ||
    newKey !== "" ||
    key.kind === "remove";
  const host = hostOf(address);
  const heardHost = hostOf(heard);
  const askingKey = !kept.keySaved || key.kind === "replace";

  function changed() {
    setProblem(null);
    setTested(null);
  }

  async function test() {
    if (tested === "testing") return;
    if (!address.trim() || !model.trim())
      return setTested({ ok: false, problem: "Enter the address and the model to test them." });
    setTested("testing");
    const answer = await aiFor(client).test({
      address: address.trim(),
      model: model.trim(),
      ...(newKey ? { key: newKey } : {}),
    });
    // Without a reason, they chose not to confirm it was them.
    if (alive.current) setTested(answer.ok || answer.problem ? answer : null);
  }

  async function save(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await aiFor(client).save({
      enabled,
      address: address.trim(),
      model: model.trim(),
      ...(newKey ? { key: newKey } : key.kind === "remove" ? { key: "" } : {}),
      summaries,
      translation,
      transcriptionAddress: heard.trim(),
      transcriptionModel: heardModel.trim(),
    });
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError) return setProblem(saveProblem(answer));
    show(answer);
    saved();
  }

  return (
    <section>
      <UnsavedGuard dirty={dirty && !busy} what="the AI settings" />
      <p className="mb-4 text-sm text-ink-dim">
        Let people summarise conversations and translate messages with a model you choose, such as
        one running on this computer with Ollama. Each person sees only their own summaries and
        translations. Nothing is posted.
      </p>
      <form onSubmit={(event) => void save(event)} noValidate className="space-y-6">
        <fieldset className="space-y-3">
          <legend className="mb-2 text-[13px] font-medium text-ink-dim">AI</legend>
          <Choice
            type="radio"
            name={`${id}-enabled`}
            checked={!enabled}
            onChange={() => {
              setEnabled(false);
              changed();
            }}
            label="Off"
            about="Nobody can summarise or translate, and nothing is sent to a model."
          />
          <Choice
            type="radio"
            name={`${id}-enabled`}
            checked={enabled}
            onChange={() => {
              setEnabled(true);
              changed();
            }}
            label="On"
            about="Uses a server that answers as OpenAI's chat API does."
          />
        </fieldset>

        {enabled && (
          <div className="space-y-4">
            <Field
              label="Address"
              describedBy={host ? `${id}-sent` : undefined}
              hint="Up to and including /v1, such as http://localhost:11434/v1 for Ollama on this computer, or https://api.openai.com/v1."
            >
              {(wiring) => (
                <input
                  {...wiring}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={AI_ADDRESS_MAX}
                  value={address}
                  placeholder="http://localhost:11434/v1"
                  onChange={(event) => {
                    setAddress(event.target.value);
                    changed();
                  }}
                  className={inputCls}
                />
              )}
            </Field>
            {host && (
              <p
                id={`${id}-sent`}
                className="rounded-lg bg-ink/[0.04] px-3 py-2 text-[13px] text-ink-dim"
              >
                Messages people summarise or translate are sent to <strong>{host}</strong>. Nothing
                is sent until someone asks.
              </p>
            )}
            <Field label="Model" hint="As the server names it, such as llama3.2 or gpt-4o-mini.">
              {(wiring) => (
                <input
                  {...wiring}
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={AI_MODEL_MAX}
                  value={model}
                  onChange={(event) => {
                    setModel(event.target.value);
                    changed();
                  }}
                  className={inputCls}
                />
              )}
            </Field>
            {askingKey ? (
              <Field
                label="Key"
                hint={
                  kept.keySaved
                    ? "The new key replaces the saved one when you save."
                    : "Only if the server asks for one. It stays on this server and is never shown again."
                }
              >
                {(wiring) => (
                  <input
                    {...wiring}
                    ref={keyInput}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={AI_KEY_MAX}
                    value={key.kind === "replace" ? key.value : ""}
                    onChange={(event) => {
                      setKey({ kind: "replace", value: event.target.value });
                      changed();
                    }}
                    className={inputCls}
                  />
                )}
              </Field>
            ) : (
              <div className="space-y-1.5">
                <p className="text-[13px] font-medium text-ink-dim">Key</p>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {key.kind === "remove" ? (
                    <>
                      <span className="text-ink">Removed when you save.</span>
                      <button
                        type="button"
                        className={buttonClass("quiet")}
                        onClick={() => {
                          setKey({ kind: "keep" });
                          changed();
                        }}
                      >
                        Keep the key
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-ink">Saved</span>
                      <button
                        type="button"
                        className={buttonClass("secondary")}
                        onClick={() => {
                          setKey({ kind: "replace", value: "" });
                          changed();
                        }}
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        className={buttonClass("quiet")}
                        onClick={() => {
                          setKey({ kind: "remove" });
                          changed();
                        }}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void test()}
                aria-disabled={tested === "testing" || undefined}
                className={buttonClass("secondary")}
              >
                {tested === "testing" ? "Testing…" : "Test"}
              </button>
              {tested && tested !== "testing" && (
                <p
                  role={tested.ok ? "status" : "alert"}
                  className={`min-w-0 text-sm ${tested.ok ? "text-ink" : "text-alert"}`}
                >
                  {tested.ok ? `It works. The model said: “${tested.reply}”` : tested.problem}
                </p>
              )}
            </div>
            <fieldset className="space-y-3">
              <legend className="mb-2 text-[13px] font-medium text-ink-dim">
                What people can do
              </legend>
              <Choice
                type="checkbox"
                checked={summaries}
                onChange={() => {
                  setSummaries(!summaries);
                  changed();
                }}
                label="Summaries"
                about="Summarise a thread, or a conversation's unread or recent messages."
              />
              <Choice
                type="checkbox"
                checked={translation}
                onChange={() => {
                  setTranslation(!translation);
                  changed();
                }}
                label="Translation"
                about="Translate someone else's message into the reader's language."
              />
            </fieldset>
            <fieldset className="space-y-4">
              <legend className="mb-2 text-[13px] font-medium text-ink-dim">Call notes</legend>
              <p className="text-[13px] text-ink-dim">
                Anyone in a call can take notes. Everyone in it is asked first, and only the voices
                of those who say yes are written down. The notes are posted in the conversation when
                they stop.
              </p>
              <Field
                label="Transcription address"
                describedBy={heardHost ? `${id}-heard` : undefined}
                hint="A server that writes down speech as OpenAI's audio API does, such as https://api.openai.com/v1. Leave it empty to keep call notes off."
              >
                {(wiring) => (
                  <input
                    {...wiring}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={AI_ADDRESS_MAX}
                    value={heard}
                    onChange={(event) => {
                      setHeard(event.target.value);
                      changed();
                    }}
                    className={inputCls}
                  />
                )}
              </Field>
              {heardHost && (
                <p
                  id={`${id}-heard`}
                  className="rounded-lg bg-ink/[0.04] px-3 py-2 text-[13px] text-ink-dim"
                >
                  The voices of people who choose Include me are sent to{" "}
                  <strong>{heardHost}</strong>.{" "}
                  {heardHost === host
                    ? "The key above goes with them."
                    : "The key above stays here, since it is another server."}
                </p>
              )}
              {heard.trim() && (
                <Field
                  label="Transcription model"
                  hint="As the server names it, such as whisper-1."
                >
                  {(wiring) => (
                    <input
                      {...wiring}
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={AI_MODEL_MAX}
                      value={heardModel}
                      onChange={(event) => {
                        setHeardModel(event.target.value);
                        changed();
                      }}
                      className={inputCls}
                    />
                  )}
                </Field>
              )}
            </fieldset>
          </div>
        )}

        {problem && (
          <p role="alert" className="text-sm text-alert">
            {problem}
          </p>
        )}
        <button type="submit" aria-disabled={busy || undefined} className={buttonClass("primary")}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </section>
  );
}
