import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  GIF_ADDRESS_MAX,
  GIF_KEY_MAX,
  type GifLoading,
  type GifProvider,
  type GifRating,
  type GifSearches,
  type GifSettings as Settings,
  type GifTestResult,
} from "@ownbase/protocol";
import { ApiError, refusalReason } from "@ownbase/client-core";
// Its own entry, so GIF search is fetched with this window, not the first download.
import { gifSearchFor } from "@ownbase/client-core/gifs";
import { useClient } from "../context.js";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import { failureText } from "../lib/failure.js";
import { useSaved } from "../lib/savedNote.js";
import { buttonClass } from "./Button.js";
import { Field, inputCls } from "./TextField.js";

/** Each choice of provider: its name, where its key comes from and what that costs. */
const PROVIDERS: { id: GifProvider | null; label: string; about: ReactNode }[] = [
  { id: null, label: "Off", about: "Nobody can search for or send GIFs. GIFs already sent stay." },
  {
    id: "giphy",
    label: "GIPHY",
    about: (
      <>
        Get a key at developers.giphy.com. A new key allows 100 searches an hour until GIPHY
        approves it for production.
      </>
    ),
  },
  {
    id: "klipy",
    label: "KLIPY",
    about: (
      <>
        Get a key at partner.klipy.com. A key in testing allows 100 requests an hour until KLIPY
        gives it production access.
      </>
    ),
  },
  {
    id: "tenor",
    label: "Tenor-compatible service",
    about: (
      <>
        A service that answers as Tenor&apos;s API did, such as Gifbox, or one you host.
        Tenor&apos;s own API closed on 30 June 2026.
      </>
    ),
  },
];

const RATINGS: { id: GifRating; label: string; about: string }[] = [
  { id: "g", label: "G", about: "Suitable for everyone." },
  { id: "pg", label: "PG", about: "Mild language or jokes some may not like." },
  { id: "pg-13", label: "PG-13", about: "Stronger language and suggestive jokes, no nudity." },
];

const NAMES: Record<GifProvider, string> = {
  giphy: "GIPHY",
  klipy: "KLIPY",
  tenor: "the service",
};

/** What went wrong saving, said under the form. */
function saveProblem(err: ApiError): string {
  if (err.code === "admin_only")
    return "Only the workspace's owner and admins can change the GIF settings.";
  return refusalReason(err) ?? failureText("The GIF settings were not saved.", err, "Try again.");
}

function Choice({
  name,
  checked,
  onChange,
  label,
  about,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  about: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 text-sm text-ink">
      <input type="radio" name={name} className="mt-1" checked={checked} onChange={onChange} />
      <span>
        {label}
        <span className="block text-[13px] text-ink-dim">{about}</span>
      </span>
    </label>
  );
}

/**
 * Workspace settings → GIFs (K21): the provider and its key, the content
 * rating, for GIPHY and KLIPY where searches run (K21b), and for a
 * Tenor-compatible service how its pictures load. Off
 * until someone chooses. A key is kept on the server; this shows only
 * whether one is, and the test button runs one search to say plainly
 * whether it works, from where searches will run.
 */
export function GifSettings() {
  const client = useClient();
  const saved = useSaved();
  const id = useId();
  const [kept, setKept] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<GifProvider | null>(null);
  const [key, setKey] = useState("");
  const [address, setAddress] = useState("");
  const [rating, setRating] = useState<GifRating>("g");
  const [loading, setLoading] = useState<GifLoading>("proxy");
  const [searches, setSearches] = useState<GifSearches>("device");
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [tested, setTested] = useState<GifTestResult | "testing" | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  function show(settings: Settings) {
    setKept(settings);
    setProvider(settings.provider);
    setAddress(settings.address ?? "");
    setRating(settings.rating);
    setLoading(settings.loading);
    setSearches(settings.searches);
    setKey("");
  }

  useEffect(() => {
    alive.current = true;
    void gifSearchFor(client)
      .settings()
      .then((answer) => {
        if (!alive.current) return;
        if (answer instanceof ApiError)
          setLoadProblem(
            failureText("The GIF settings could not be loaded.", answer, "Try again later."),
          );
        else show(answer);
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
  if (!kept) return <p className="text-sm text-ink-faint">Loading the GIF settings…</p>;

  const dirty =
    provider !== kept.provider ||
    key.trim() !== "" ||
    address.trim() !== (kept.address ?? "") ||
    rating !== kept.rating ||
    loading !== kept.loading ||
    searches !== kept.searches;
  const keySet = provider ? kept.keys[provider] : false;
  const device = provider === "giphy" || provider === "klipy";

  function changed() {
    setProblem(null);
    setTested(null);
  }

  async function test() {
    if (!provider || tested === "testing") return;
    setTested("testing");
    const answer = await gifSearchFor(client).test({
      provider,
      ...(key.trim() ? { key: key.trim() } : {}),
      ...(provider === "tenor" ? { address: address.trim() } : { searches }),
      rating,
    });
    // Without a reason, they chose not to confirm it was them.
    if (alive.current) setTested(answer.ok || answer.problem ? answer : null);
  }

  async function save(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const answer = await gifSearchFor(client).save({
      provider,
      ...(provider && key.trim() ? { key: key.trim() } : {}),
      ...(provider === "tenor" ? { address: address.trim() } : {}),
      rating,
      loading,
      searches,
    });
    if (!alive.current) return;
    setBusy(false);
    if (answer instanceof ApiError) return setProblem(saveProblem(answer));
    show(answer);
    saved();
  }

  const source = provider ? NAMES[provider] : "";
  return (
    <section>
      <UnsavedGuard dirty={dirty && !busy} what="the GIF settings" />
      <p className="mb-4 text-sm text-ink-dim">
        Let people search for GIFs and send them, from the emoji picker or with /gif. Off until you
        choose a provider and give its key.
      </p>
      <form onSubmit={(event) => void save(event)} noValidate className="space-y-6">
        <fieldset className="space-y-3">
          <legend className="mb-2 text-[13px] font-medium text-ink-dim">Provider</legend>
          {PROVIDERS.map((p) => (
            <Choice
              key={p.label}
              name={`${id}-provider`}
              checked={provider === p.id}
              onChange={() => {
                setProvider(p.id);
                setKey("");
                changed();
              }}
              label={p.label}
              about={p.about}
            />
          ))}
        </fieldset>

        {provider && (
          <div className="space-y-4">
            {device && (
              <fieldset className="space-y-3">
                <legend className="mb-2 text-[13px] font-medium text-ink-dim">
                  Where searches run
                </legend>
                <Choice
                  name={`${id}-searches`}
                  checked={searches === "device"}
                  onChange={() => {
                    setSearches("device");
                    changed();
                  }}
                  label="Each person's app"
                  about={`As ${source}'s terms require. Each app searches ${source} and loads GIFs from it, so ${source} sees each person's address. Members can see the key, so any of them could use it and spend its hourly limit.`}
                />
                <Choice
                  name={`${id}-searches`}
                  checked={searches === "server"}
                  onChange={() => {
                    setSearches("server");
                    changed();
                  }}
                  label="This server only"
                  about={`This server searches ${source} and passes its GIFs on, so ${source} sees only this server's address and the key stays here. This goes against ${source}'s terms, and ${source} may limit or block the key. Everyone's searches share the key's hourly limit, so this server keeps results for 10 minutes.`}
                />
              </fieldset>
            )}
            {provider === "tenor" && (
              <Field
                label="Service address"
                hint="Up to and including /v2, such as https://compat.gifbox.me/v2."
              >
                {(wiring) => (
                  <input
                    {...wiring}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={GIF_ADDRESS_MAX}
                    value={address}
                    placeholder="https://"
                    onChange={(event) => {
                      setAddress(event.target.value);
                      changed();
                    }}
                    className={inputCls}
                  />
                )}
              </Field>
            )}
            <Field
              label={provider === "tenor" ? "Key" : `Key from ${source}`}
              hint={
                keySet
                  ? "A key is saved. Enter a new one only to replace it."
                  : `Paste the key ${source === "the service" ? "the service gave you" : `from ${source}`}.`
              }
            >
              {(wiring) => (
                <input
                  {...wiring}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={GIF_KEY_MAX}
                  value={key}
                  placeholder={keySet ? "Saved" : ""}
                  onChange={(event) => {
                    setKey(event.target.value);
                    changed();
                  }}
                  className={inputCls}
                />
              )}
            </Field>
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
                  className={`text-sm ${tested.ok ? "text-ink" : "text-alert"}`}
                >
                  {tested.ok
                    ? `It works. A search for "hello" found ${tested.count} GIFs.`
                    : tested.problem}
                </p>
              )}
            </div>
          </div>
        )}

        {provider && (
          <fieldset className="space-y-3">
            <legend className="mb-2 text-[13px] font-medium text-ink-dim">Content rating</legend>
            <p className="text-[13px] text-ink-dim">
              The most a GIF can be rated. {source.charAt(0).toUpperCase() + source.slice(1)} rates
              each one on its own scale, matched to this one.
            </p>
            {RATINGS.map((r) => (
              <Choice
                key={r.id}
                name={`${id}-rating`}
                checked={rating === r.id}
                onChange={() => {
                  setRating(r.id);
                  changed();
                }}
                label={r.label}
                about={r.about}
              />
            ))}
          </fieldset>
        )}

        {provider === "tenor" && (
          <fieldset className="space-y-3">
            <legend className="mb-2 text-[13px] font-medium text-ink-dim">How pictures load</legend>
            <Choice
              name={`${id}-loading`}
              checked={loading === "proxy"}
              onChange={() => setLoading("proxy")}
              label="Through this server"
              about="The service never sees who is reading. This server uses more bandwidth."
            />
            <Choice
              name={`${id}-loading`}
              checked={loading === "direct"}
              onChange={() => setLoading("direct")}
              label="Straight from the service"
              about="Uses less of this server's bandwidth, but the service sees the address of each person who sees a GIF."
            />
          </fieldset>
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
