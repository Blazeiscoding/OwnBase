import { useCallback, useEffect, useId, useRef, useState } from "react";
import { PASSWORD_MAX, type SignInMethod } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { accountError } from "../lib/account.js";
import { beginSingleSignOn } from "../lib/singleSignOn.js";
import { buttonClass } from "./Button.js";
import { Dialog } from "./Dialog.js";
import { TextField } from "./TextField.js";
import {
  NO_SECOND_STEP,
  SecondStepField,
  secondProofOf,
  secondStepMissing,
  secondStepRefused,
  type SecondStep,
} from "./SecondStepField.js";

/**
 * Asks an owner or admin to show it is them, when the workspace refuses a
 * change because their sign-in is more than ten minutes old. It opens over
 * whatever they were changing, which waits under it: confirmed, the change
 * goes through, and cancelled, the control is as it was.
 */
export function ConfirmItsYou() {
  const client = useClient();
  const [answer, setAnswer] = useState<((confirmed: boolean) => void) | null>(null);
  useEffect(() => {
    let waiting: ((confirmed: boolean) => void) | null = null;
    const stop = client.account.confirmWith(
      () =>
        new Promise((resolve) => {
          waiting = (confirmed) => {
            waiting = null;
            setAnswer(null);
            resolve(confirmed);
          };
          setAnswer(() => waiting);
        }),
    );
    return () => {
      stop();
      // Nobody is left to ask, so nothing waits for an answer.
      waiting?.(false);
    };
  }, [client]);
  return answer ? <ConfirmItsYouDialog onAnswer={answer} /> : null;
}

/** What this account can show it is them with. */
interface Ways {
  ownerPasswordsOnly: boolean;
  /** The single sign-ons this account is linked to. */
  linked: SignInMethod[];
  /** Single sign-ons it could link. */
  unlinked: SignInMethod[];
}

function ConfirmItsYouDialog({ onAnswer }: { onAnswer: (confirmed: boolean) => void }) {
  const client = useClient();
  const platform = usePlatform();
  const self = useWorkspace((s) => s.self);
  const workspaceName = useWorkspace((s) => s.workspaceName);
  const aboutId = useId();
  const [ways, setWays] = useState<Ways | null>(null);
  const [password, setPassword] = useState("");
  /** The account has two-step sign-in, so a code goes with the password (S3). */
  const [twoStepOn, setTwoStepOn] = useState(false);
  const [second, setSecond] = useState<SecondStep>(NO_SECOND_STEP);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [ssoError, setSsoError] = useState<string | null>(null);
  /** The desktop app has opened the system's browser to sign in there. */
  const [away, setAway] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    void client.account.twoStep().then((status) => {
      // Without an answer the field comes if the workspace asks for it.
      if (alive.current && !(status instanceof ApiError) && status.enabled) setTwoStepOn(true);
    });
    const found = await client.account.linkedSignIns();
    // Without an answer the password is asked for, which most people have.
    if (!alive.current || found instanceof ApiError) return;
    const isLinked = (method: SignInMethod) => !!found.links[method.id]?.connected;
    setWays({
      ownerPasswordsOnly: found.ownerPasswordsOnly,
      linked: found.methods.filter(isLinked),
      unlinked: found.methods.filter((method) => !isLinked(method)),
    });
  }, [client]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  async function confirm(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    if (!password) {
      setError("Enter your password.");
      field.current?.focus();
      return;
    }
    const proof = twoStepOn ? secondProofOf(second) : null;
    if (twoStepOn && !proof) {
      setCodeError(secondStepMissing(second));
      codeField.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setCodeError(null);
    const failed = await client.account.confirmPassword(password, proof ?? undefined);
    if (!alive.current) return;
    setBusy(false);
    if (!failed) {
      onAnswer(true);
      return;
    }
    const aboutCode = secondStepRefused(failed, second);
    if (aboutCode) {
      setTwoStepOn(true);
      setCodeError(aboutCode);
      codeField.current?.focus();
      codeField.current?.select();
      return;
    }
    // Single sign-on became the only way in since this opened.
    if (failed.code === "sso_required") void load();
    setError(
      failed.code === "invalid_credentials"
        ? "That isn't your password. Try again."
        : failed.code === "network_error"
          ? "Could not reach the workspace. Check your connection, then try again."
          : accountError(failed),
    );
    field.current?.focus();
    field.current?.select();
  }

  async function signInAgain(method: SignInMethod) {
    setSsoError(null);
    try {
      await beginSingleSignOn(platform, client.baseUrl, method);
      if (platform.kind === "desktop" && alive.current) setAway(true);
    } catch (err) {
      if (alive.current) setSsoError((err as Error).message);
    }
  }

  const byPassword = !ways?.ownerPasswordsOnly || self?.role === "owner";
  const linked = ways?.linked ?? [];
  const names = (ways?.unlinked ?? []).map((method) => method.name).join(" or ");
  const name = workspaceName || "this workspace";
  const signInButtons = linked.map((method, at) => (
    <button
      key={method.id}
      type="button"
      className={buttonClass(byPassword || at > 0 ? "secondary" : "primary")}
      onClick={() => void signInAgain(method)}
    >
      Sign in with {method.name} again
    </button>
  ));

  return (
    <Dialog
      title="Confirm it's you"
      width={400}
      describedBy={aboutId}
      startsInField
      onClose={() => onAnswer(false)}
    >
      <p id={aboutId} className="text-sm text-ink-dim">
        {byPassword
          ? `Changing ${name} needs your password${twoStepOn ? " and a code from your authenticator app" : ""}. You won't be asked again for 10 minutes.`
          : linked.length > 0
            ? `Changing ${name} needs a recent sign-in. Sign in again, then make the change within 10 minutes.`
            : names
              ? `Changing ${name} needs a recent sign-in with ${names}, and your account isn't linked to it yet. Link it in Account settings, under Security. Then sign out, and sign in with ${names}.`
              : `Changing ${name} needs a recent sign-in. Sign out, sign in again, then make the change within 10 minutes.`}
      </p>
      {byPassword && (
        <form noValidate className="mt-4" onSubmit={(event) => void confirm(event)}>
          {/* For a password manager, which keeps one for each account. */}
          <input
            hidden
            readOnly
            type="text"
            name="username"
            autoComplete="username"
            value={self?.handle ?? ""}
          />
          <TextField
            ref={field}
            label={self ? `Password for @${self.handle}` : "Password"}
            type="password"
            name="password"
            autoComplete="current-password"
            maxLength={PASSWORD_MAX}
            value={password}
            error={error}
            onChange={(event) => {
              setPassword(event.target.value);
              setError(null);
            }}
          />
          {twoStepOn && (
            <div className="mt-3">
              <SecondStepField
                ref={codeField}
                value={second}
                error={codeError}
                busy={busy}
                onChange={(next) => {
                  setSecond(next);
                  setCodeError(null);
                }}
              />
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={buttonClass("quiet")} onClick={() => onAnswer(false)}>
              Cancel
            </button>
            <button
              type="submit"
              className={buttonClass("primary")}
              aria-disabled={busy || undefined}
            >
              {busy ? "Checking…" : "Confirm"}
            </button>
          </div>
        </form>
      )}
      {linked.length > 0 && (
        <div className={byPassword ? "mt-5 border-t border-edge pt-4" : "mt-4"}>
          <p className="text-sm text-ink-dim">
            {byPassword && "No password? Sign in again instead. "}
            The workspace opens again after that, and anything you typed and didn&apos;t save is
            lost.
          </p>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            {!byPassword && (
              <button
                type="button"
                className={buttonClass("quiet")}
                onClick={() => onAnswer(false)}
              >
                Cancel
              </button>
            )}
            {signInButtons}
          </div>
          {away && (
            <p role="status" className="mt-3 text-sm text-ink-dim">
              Finish signing in in your browser. It brings you back here.
            </p>
          )}
          {ssoError && (
            <p role="alert" className="mt-3 text-sm text-alert">
              {ssoError}
            </p>
          )}
        </div>
      )}
      {!byPassword && linked.length === 0 && (
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            className={buttonClass("secondary")}
            onClick={() => onAnswer(false)}
          >
            Close
          </button>
        </div>
      )}
    </Dialog>
  );
}
