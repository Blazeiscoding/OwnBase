import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { SignInConnection, SignInMethod } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { failureText } from "../lib/failure.js";
import { buttonClass } from "./Button.js";
import { inputCls } from "./TextField.js";
import { Swap } from "./Motion.js";

/**
 * The workspace's single sign-on in Account settings, under Security (P9):
 * whether this account is linked to its provider, Link to sign in there in
 * a browser, and Unlink. Accounts have no email address to match on, so
 * linking is how an account that exists signs in that way. An admin who
 * cannot sign in again to show it is them is mailed a code to enter first
 * (S3). Nothing shows where the workspace has no single sign-on, or for a
 * guest.
 */
export function LinkedSignIns() {
  const client = useClient();
  const self = useWorkspace((s) => s.self);
  const id = useId();
  const [methods, setMethods] = useState<SignInMethod[]>([]);
  const [links, setLinks] = useState<Record<string, SignInConnection>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Linking was opened in a browser; what it says is asked again on coming back. */
  const [away, setAway] = useState(false);
  /** A code was mailed before linking `method`; the attempt it goes back with. */
  const [mailed, setMailed] = useState<{
    method: SignInMethod;
    emailed: string;
    attempt: string;
  } | null>(null);
  const [code, setCode] = useState("");
  const alive = useRef(true);
  const owned = !!self && self.role !== "guest";

  const load = useCallback(async () => {
    const linked = await client.account.linkedSignIns();
    // One that fails is asked again next time Account settings opens; nothing here is urgent.
    if (!alive.current || linked instanceof ApiError) return;
    setMethods(linked.methods);
    setLinks(linked.links);
  }, [client]);
  useEffect(() => {
    alive.current = true;
    if (owned) void load();
    return () => {
      alive.current = false;
    };
  }, [load, owned]);
  useEffect(() => {
    if (!away) return;
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [away, load]);

  if (!owned || methods.length === 0) return null;

  async function link(method: SignInMethod, proof?: { attempt: string; code: string }) {
    setBusy(true);
    setError(null);
    const url = await client.account.linkSignInUrl(method, proof);
    if (!alive.current) return;
    setBusy(false);
    if (url instanceof ApiError) {
      // A wrong code can be typed again; a code that no longer works cannot.
      if (url.code !== "email_code_wrong") setMailed(null);
      setError(failureText("Linking did not start.", url, "Try again."));
      return;
    }
    if (typeof url !== "string") {
      setCode("");
      setMailed({ method, ...url });
      return;
    }
    setMailed(null);
    // In a new tab, or the system's browser in the desktop app: this window stays signed in.
    window.open(url, "_blank", "noopener");
    setAway(true);
  }

  function sendCode(event: React.SubmitEvent) {
    event.preventDefault();
    if (!mailed || busy) return;
    if (!code.trim()) {
      setError("Enter the code from the email.");
      return;
    }
    void link(mailed.method, { attempt: mailed.attempt, code: code.trim() });
  }

  async function unlink(method: SignInMethod) {
    setBusy(true);
    setError(null);
    const now = await client.account.unlinkSignIn(method);
    if (!alive.current) return;
    setBusy(false);
    if (now instanceof ApiError) setError(failureText("Could not unlink it.", now, "Try again."));
    else setLinks((current) => ({ ...current, [method.id]: now }));
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mt-6 border-t border-edge pt-5">
      <h3 id={`${id}-title`} className="font-semibold">
        Single sign-on
      </h3>
      {methods.map((method) => {
        const linked = links[method.id];
        return (
          <div key={method.id}>
            <p className="mt-1 text-sm text-ink-dim">
              {linked?.connected
                ? `Linked. You can sign in with ${method.name}${linked.as ? ` as ${linked.as}` : ""}.`
                : `Link your ${method.name} account to sign in to this workspace with it.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {linked?.connected ? (
                <button
                  type="button"
                  className={buttonClass("secondary")}
                  disabled={busy}
                  onClick={() => void unlink(method)}
                >
                  Unlink
                </button>
              ) : mailed?.method.id === method.id ? null : (
                <button
                  type="button"
                  className={buttonClass("primary")}
                  disabled={busy}
                  onClick={() => void link(method)}
                >
                  Link {method.name}
                </button>
              )}
            </div>
          </div>
        );
      })}
      {mailed && (
        <form noValidate onSubmit={sendCode} className="mt-3 space-y-3">
          <div>
            <label className="block text-sm" htmlFor={`${id}-code`}>
              Code from the email
            </label>
            <p className="mt-1 text-sm text-ink-dim">
              To link {mailed.method.name}, enter the code we sent to {mailed.emailed}.
            </p>
            <input
              id={`${id}-code`}
              className={`${inputCls} mt-2 max-w-48 font-mono tracking-widest`}
              inputMode="numeric"
              autoComplete="one-time-code"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              maxLength={16}
              readOnly={busy}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={buttonClass("primary")}
              aria-disabled={busy || undefined}
            >
              <Swap text>{busy ? "Checking…" : `Link ${mailed.method.name}`}</Swap>
            </button>
            <button
              type="button"
              className={buttonClass("secondary")}
              disabled={busy}
              onClick={() => {
                setMailed(null);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {away && !error && !methods.every((m) => links[m.id]?.connected) && (
        <p role="status" className="mt-3 text-sm text-ink-dim">
          Finish in the browser that opened, then come back here.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}
