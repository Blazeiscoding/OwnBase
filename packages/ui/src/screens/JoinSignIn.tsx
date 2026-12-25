import {
  useEffect,
  useEffectEvent,
  useId,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  endpoints,
  DISPLAY_NAME_MAX,
  HANDLE_MAX,
  HANDLE_MIN,
  isHandle,
  PASSWORD_MIN,
} from "@ownbase/protocol";
import {
  DEFAULT_WORKSPACE_NAME,
  WORKSPACE_NAME_MAX,
  type ServerInfo,
  type SignInMethod,
} from "@ownbase/protocol";
import { Api, ApiError } from "@ownbase/client-core";
import type { Platform, SavedServer } from "../platform.js";
import { Icon } from "../components/Icon.js";
import { host } from "../lib/connection.js";
import { useWorkspaceIconUrl } from "../lib/workspaceIcon.js";
import { WorkspaceIcon } from "../components/WorkspaceIcon.js";
import { buttonClass } from "../components/Button.js";
import { inputClass } from "../components/TextField.js";
import { useTabs } from "../lib/useTabs.js";
import { Swap, useChanges } from "../components/Motion.js";
import { beginSingleSignOn, redeemSingleSignOn } from "../lib/singleSignOn.js";
import type { SignedOutFrom } from "../lib/signOut.js";
import { ForgotPasswordForm, NewPasswordForm } from "./JoinRecovery.js";
import { knownDeviceFor, rememberKnownDevice } from "../lib/knownDevices.js";

/** How a sign-in came about, where it matters to what opens next. */
export interface Connected {
  /** This account was just created as the workspace's first, so its owner. */
  founded?: boolean;
}

/** What the sign-in form says when the workspace ended the sign-in it replaces. */
export function endedNote(ended: SignedOutFrom): string {
  const name = ended.workspaceName || host(ended.url);
  return ended.handle.startsWith("guest-")
    ? `Your guest visit to ${name} has ended. Join again to carry on.`
    : `You were signed out of ${name}, perhaps from another device. Sign in again to carry on. Your drafts are kept.`;
}

interface AuthCardProps {
  url: string;
  info: ServerInfo;
  savedHandle?: string;
  /** Why this form is back: the workspace ended the sign-in before it. */
  endedNote?: string;
  presetInviteCode?: string;
  presetClaimCode?: string;
  presetSsoCode?: string;
  /** From a mailed link to set a new password (G10). */
  resetToken?: string;
  platform: Pick<Platform, "kind" | "storage">;
  onBack: () => void;
  onConnected: (server: SavedServer, how?: Connected) => void;
}

/**
 * Where the card is in signing in. One value, so a step left behind cannot
 * linger under the next one.
 */
type Step =
  /** The sign-in, account and guest forms. */
  | { kind: "credentials" }
  /** Asking for a mailed link to get back in (G10). */
  | { kind: "forgot" }
  /** Choosing a password from that link. */
  | { kind: "reset" }
  /**
   * The password was right for an account with two-step sign-in (E11): a
   * code from its authenticator app, or one of its recovery codes, is asked
   * for before going in.
   */
  | { kind: "secondStep"; challenge: string }
  /**
   * The password just used was issued by someone else, an admin reset or
   * host recovery. The workspace is closed to this account until it chooses
   * its own, so the card asks for one instead of going in.
   */
  | { kind: "mustReplace"; token: string; current: string }
  /** Signed in with a recovery code: how many are left is said before going in. */
  | { kind: "recoveryNote"; server: SavedServer; left: number };

/** What moves the card from one step to another. */
type StepEvent =
  | { type: "back" }
  | { type: "forgot" }
  | { type: "codeNeeded"; challenge: string }
  | { type: "passwordIssued"; token: string; current: string }
  | { type: "recoveryCodeUsed"; server: SavedServer; left: number };

function stepAfter(_step: Step, event: StepEvent): Step {
  switch (event.type) {
    case "back":
      return { kind: "credentials" };
    case "forgot":
      return { kind: "forgot" };
    case "codeNeeded":
      return { kind: "secondStep", challenge: event.challenge };
    case "passwordIssued":
      return { kind: "mustReplace", token: event.token, current: event.current };
    case "recoveryCodeUsed":
      return { kind: "recoveryNote", server: event.server, left: event.left };
  }
}

/** What the credentials form holds, kept while other steps show. */
interface Credentials {
  mode: Mode;
  handle: string;
  displayName: string;
  password: string;
  inviteCode: string;
  claimCode: string;
  /** The workspace's name, asked first of its first account. */
  newName: string;
  requiresClaim: boolean;
  requiresInvite: boolean;
  /** Back from choosing a new password from a mailed link. */
  passwordSet: boolean;
}

/** What every step shares with the card. */
interface StepContext {
  card: AuthCardProps;
  /** The base of the steps' field ids. */
  id: string;
  error: string | null;
  setError: (error: string | null) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  /** The class that shakes a refused form. */
  shake: string;
  /**
   * Which attempt is current. An answer to an older one, or one that comes
   * after the card is gone, is not acted on: going back or leaving means the
   * person no longer wants it.
   */
  attempt: RefObject<number>;
  go: (event: StepEvent) => void;
}

const fieldCls = inputClass("large");
const labelCls = "mb-1.5 block text-[13px] font-medium text-ink-dim";
const hintCls = "mt-1.5 text-xs text-ink-faint";
const submitCls = buttonClass("primary", "h-10 w-full rounded-xl");
const quietCls =
  "w-full text-center text-[13px] text-ink-dim underline-offset-2 transition-colors hover:text-ink hover:underline";
const noteCls = "mb-4 rounded-xl border border-edge bg-ink/[0.04] px-3.5 py-3 text-sm text-ink-dim";

function Refusal({ error }: { error: string | null }) {
  return (
    error && (
      <p role="alert" className="animate-text-in text-sm text-alert">
        {error}
      </p>
    )
  );
}

export function AuthCard(props: AuthCardProps) {
  const hasUsers = props.info.userCount > 0;
  const isFirstUser = !hasUsers;
  // Anyone may see it before signing in, as they see the workspace's name.
  const icon = useWorkspaceIconUrl(props.url, props.info.iconVersion);
  const guestAllowed = hasUsers && props.info.accessPolicy === "guest_allowed";
  const [step, go] = useReducer(stepAfter, null, (): Step =>
    props.resetToken && hasUsers ? { kind: "reset" } : { kind: "credentials" },
  );
  const [form, setForm] = useState((): Credentials => ({
    // An empty workspace has nothing to sign in to, even if we remember a
    // handle here, and someone arriving with an invite has no account to sign
    // in with. Where guests are welcome, joining as one comes first, unless
    // this device remembers an account here.
    mode: props.resetToken
      ? "login"
      : isFirstUser || props.presetInviteCode
        ? "register"
        : guestAllowed && !(props.savedHandle && !props.savedHandle.startsWith("guest-"))
          ? "guest"
          : "login",
    handle: props.savedHandle ?? "",
    displayName: "",
    password: "",
    inviteCode: props.presetInviteCode ?? "",
    // A claim link brings its code: kept for an empty workspace only, where
    // it is asked for, and shown so the person sees what they are using.
    claimCode: isFirstUser ? (props.presetClaimCode ?? "") : "",
    // Asked first of the workspace's first account, as Slack and Discord ask
    // it, so the invite sent next already says what it is called.
    newName:
      isFirstUser && props.info.workspaceName !== DEFAULT_WORKSPACE_NAME
        ? props.info.workspaceName
        : "",
    requiresClaim: !!props.info.requiresClaim,
    // An admin can make the workspace invite-only while this page is open:
    // the refusal then brings the code's field, which the page did not show.
    requiresInvite: !!props.info.requiresInvite,
    passwordSet: false,
  }));
  const edit = (change: Partial<Credentials>) => setForm((now) => ({ ...now, ...change }));
  const [error, setError] = useState<string | null>(null);
  // A form that was refused shakes its head. Each new refusal shakes it again:
  // one that replaces another takes the twin animation, which starts afresh.
  const refusals = useChanges(error);
  const shake = error ? (refusals % 2 ? "animate-shake" : "animate-shake-again") : "";
  const [busy, setBusy] = useState(false);
  const firstField = useRef<HTMLInputElement>(null);
  const attempt = useRef(0);
  useEffect(
    () => () => {
      attempt.current = -1;
    },
    [],
  );
  const id = useId();
  /** The desktop app sent the person to their browser to sign in there. */
  const [ssoAway, setSsoAway] = useState(false);

  // A remembered username leaves only the password to type.
  const focusFirst = useEffectEvent(() => {
    const password =
      form.mode === "login" && form.handle ? document.getElementById(`${id}-password`) : null;
    (password ?? firstField.current)?.focus();
  });
  useEffect(() => focusFirst(), []);

  // Back from single sign-on with a code: it signs in with the secret this
  // device began with, so a code someone else passed on signs nobody in.
  const signedInWith = useEffectEvent((url: string, token: string, handle: string) =>
    props.onConnected({
      url,
      token,
      workspaceName: props.info.workspaceName,
      handle,
      lastUsedAt: Date.now(),
    }),
  );
  useEffect(() => {
    const code = props.presetSsoCode;
    if (!code) return;
    let gone = false;
    setBusy(true);
    redeemSingleSignOn(props.url, code).then(
      (result) => {
        if (!gone) signedInWith(props.url, result.token, result.user.handle);
      },
      (err: unknown) => {
        if (gone) return;
        // Its own failures are written for people; anything else is said here.
        setError(
          err instanceof ApiError || !(err instanceof Error) || !err.message
            ? errorMessage(err, "login")
            : err.message,
        );
        setBusy(false);
      },
    );
    return () => {
      gone = true;
    };
  }, [props.presetSsoCode, props.url]);

  async function signInWith(method: SignInMethod) {
    setError(null);
    try {
      await beginSingleSignOn(props.platform, props.url, method);
      if (props.platform.kind === "desktop") setSsoAway(true);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const steps: StepContext = {
    card: props,
    id,
    error,
    setError,
    busy,
    setBusy,
    shake,
    attempt,
    go,
  };

  return (
    <div className="card-warm sign-in-card overflow-hidden rounded-3xl p-6 sm:p-7">
      <div className="mb-6 flex flex-col items-center text-center">
        <WorkspaceIcon
          name={props.info.workspaceName}
          src={icon}
          size={56}
          className="rounded-2xl text-xl shadow-[0_8px_20px_-12px_rgb(0_0_0/0.5)]"
        />
        <h1 className="mt-4 font-brand text-2xl font-semibold tracking-tight">
          {props.info.workspaceName}
        </h1>
        <p className="mt-1 text-[13px] text-ink-faint">
          <span className="font-mono text-[12px]">{props.url.replace(/^https?:\/\//, "")}</span> ·{" "}
          {props.info.userCount === 0
            ? "No members yet"
            : `${props.info.userCount} ${props.info.userCount === 1 ? "member" : "members"}`}
        </p>
      </div>

      {step.kind === "reset" && props.resetToken ? (
        <NewPasswordForm
          url={props.url}
          token={props.resetToken}
          onDone={(signedInAs) => {
            edit({ handle: signedInAs, password: "", mode: "login", passwordSet: true });
            go({ type: "back" });
          }}
          onBack={() => go({ type: "back" })}
          onForgot={() => go({ type: "forgot" })}
        />
      ) : step.kind === "forgot" ? (
        <ForgotPasswordForm url={props.url} onBack={() => go({ type: "back" })} />
      ) : step.kind === "mustReplace" ? (
        <ReplacePasswordStep
          {...steps}
          token={step.token}
          current={step.current}
          handle={form.handle}
        />
      ) : step.kind === "recoveryNote" ? (
        <RecoveryNoteStep left={step.left} onContinue={() => props.onConnected(step.server)} />
      ) : step.kind === "secondStep" ? (
        <SecondStep
          {...steps}
          challenge={step.challenge}
          password={form.password}
          onExpired={() => {
            go({ type: "back" });
            edit({ password: "" });
          }}
        />
      ) : (
        <CredentialsStep
          {...steps}
          form={form}
          edit={edit}
          firstField={firstField}
          ssoAway={ssoAway}
          onSignInWith={(method) => void signInWith(method)}
        />
      )}
      {/* Clerk's footer band, out to the card's edges: the way back, and where what you write is kept. */}
      <div className="-mx-6 -mb-6 mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[var(--card-edge)] bg-ink/[0.03] px-6 py-3.5 sm:-mx-7 sm:-mb-7 sm:px-7">
        <button
          onClick={props.onBack}
          className="flex items-center gap-1.5 text-[13px] text-ink-dim transition-colors hover:text-ink"
        >
          <Icon name="arrow" size={13} style={{ transform: "rotate(180deg)" }} />
          All workspaces
        </button>
        <span className="flex items-center gap-1.5 text-[12px] text-ink-faint">
          <Icon name="lock" size={12} />
          Messages and files stay on this server
        </span>
      </div>
    </div>
  );
}

/** Signing in, creating an account or joining as a guest. */
function CredentialsStep({
  card,
  id,
  error,
  setError,
  busy,
  setBusy,
  shake,
  attempt,
  go,
  form,
  edit,
  firstField,
  ssoAway,
  onSignInWith,
}: StepContext & {
  form: Credentials;
  edit: (change: Partial<Credentials>) => void;
  firstField: RefObject<HTMLInputElement | null>;
  ssoAway: boolean;
  onSignInWith: (method: SignInMethod) => void;
}) {
  const { mode, handle, displayName, password, inviteCode, claimCode, newName } = form;
  const hasUsers = card.info.userCount > 0;
  const isFirstUser = !hasUsers;
  const guestAllowed = hasUsers && card.info.accessPolicy === "guest_allowed";
  const modes = guestAllowed ? GUEST_MODES : MODES;
  // Ways in besides a password (P9), and whether passwords are the owner's alone.
  const ssoMethods = hasUsers ? (card.info.signIn?.methods ?? []) : [];
  const ownerPasswordsOnly = card.info.signIn?.passwords === "owner_only";
  const tabs = useTabs({
    label: "Account",
    tabs: modes,
    selected: mode,
    onSelect(next, how) {
      edit({ mode: next });
      // A click is a choice of form, so the cursor goes to its first field,
      // which both forms share. The arrow keys leave focus on the tabs, as in
      // any tab list.
      if (how === "click") firstField.current?.focus();
    },
  });

  /**
   * What is missing or malformed, said before asking the server, with focus
   * on the field to fix. The button stays enabled: one that silently refuses
   * gives no reason, and a keyboard cannot even reach it.
   */
  function problem(): { text: string; field: "name" | "handle" | "password" } | null {
    if (mode === "guest")
      return displayName.trim()
        ? null
        : { text: "Enter the name everyone will see.", field: "name" };
    const name = handle.trim().toLowerCase();
    if (!name)
      return {
        text: mode === "login" ? "Enter your username." : "Choose a username.",
        field: "handle",
      };
    if (mode === "register" && !isHandle(name))
      return {
        text: `Usernames are ${HANDLE_MIN} to ${HANDLE_MAX} lowercase letters or numbers, and may use . _ or -.`,
        field: "handle",
      };
    if (!password) return { text: "Enter your password.", field: "password" };
    if (mode === "register" && password.length < PASSWORD_MIN)
      return {
        text: `Use at least ${PASSWORD_MIN} characters for your password.`,
        field: "password",
      };
    return null;
  }

  async function submit(e: React.SubmitEvent) {
    e.preventDefault();
    setError(null);
    const missing = problem();
    if (missing) {
      setError(missing.text);
      document
        .getElementById(`${id}-${missing.field === "name" ? "guest-name" : missing.field}`)
        ?.focus();
      return;
    }
    setBusy(true);
    const api = new Api(card.url);
    const ticket = ++attempt.current;
    try {
      const result =
        mode === "guest"
          ? await api.call(endpoints.joinAsGuest, { body: { displayName: displayName.trim() } })
          : mode === "login"
            ? await api.login({
                handle: handle.trim().toLowerCase(),
                password,
                knownDevice: await knownDeviceFor(
                  card.platform.storage,
                  card.url,
                  handle.trim().toLowerCase(),
                ),
              })
            : await api.call(endpoints.register, {
                body: {
                  handle: handle.trim().toLowerCase(),
                  displayName: displayName.trim() || handle.trim(),
                  password,
                  ...(inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
                  ...(claimCode.trim() ? { claimCode: claimCode.trim() } : {}),
                },
              });
      if (ticket !== attempt.current) return;
      if ("knownDevice" in result)
        void rememberKnownDevice(
          card.platform.storage,
          card.url,
          result.user.handle,
          result.knownDevice,
        );
      if ("twoStep" in result) {
        go({ type: "codeNeeded", challenge: result.twoStep.challenge });
        setBusy(false);
        return;
      }
      if ("mustChangePassword" in result && result.mustChangePassword) {
        go({ type: "passwordIssued", token: result.token, current: password });
        setBusy(false);
        return;
      }
      // Named as it was made. Refused, it keeps its name, and Getting
      // started still offers the step.
      let workspaceName = card.info.workspaceName;
      const wanted = newName.trim();
      if (
        mode === "register" &&
        result.user.role === "owner" &&
        wanted &&
        wanted !== card.info.workspaceName
      ) {
        try {
          ({ workspaceName } = await new Api(card.url, result.token).call(
            endpoints.renameWorkspace,
            { body: { name: wanted } },
          ));
        } catch {
          // The workspace exists and is theirs: going in matters more than its name.
        }
        if (ticket !== attempt.current) return;
      }
      card.onConnected(
        {
          url: card.url,
          token: result.token,
          workspaceName,
          handle: result.user.handle,
          lastUsedAt: Date.now(),
        },
        // The first account owns the workspace: it was made just now (UX-42).
        { founded: mode === "register" && result.user.role === "owner" },
      );
    } catch (err) {
      if (ticket !== attempt.current) return;
      if (err instanceof ApiError && err.code === "claim_required") edit({ requiresClaim: true });
      if (err instanceof ApiError && err.code === "invite_required") edit({ requiresInvite: true });
      setError(errorMessage(err, mode, { inviteCode: !!inviteCode.trim() }));
      setBusy(false);
    }
  }

  return (
    <>
      {form.passwordSet && (
        <p
          role="status"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-edge bg-ink/[0.04] px-3.5 py-3 text-sm text-ink-dim"
        >
          <Icon name="info" size={16} className="mt-0.5 shrink-0 text-ink-faint" />
          <span>Your new password is set, and every device was signed out. Sign in with it.</span>
        </p>
      )}
      {card.endedNote && !isFirstUser && !form.passwordSet && (
        <p
          role="status"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-edge bg-ink/[0.04] px-3.5 py-3 text-sm text-ink-dim"
        >
          <Icon name="info" size={16} className="mt-0.5 shrink-0 text-ink-faint" />
          <span>{card.endedNote}</span>
        </p>
      )}
      {isFirstUser && (
        <p className="mb-5 flex items-start gap-2.5 rounded-xl border border-edge bg-ink/[0.04] px-3.5 py-3 text-sm text-ink-dim">
          <Icon name="info" size={16} className="mt-0.5 shrink-0 text-ink-faint" />
          <span>This workspace is brand new. The first account becomes its owner.</span>
        </p>
      )}

      {ssoMethods.length > 0 && (
        <div className="mb-5">
          <div className="space-y-2">
            {ssoMethods.map((method) => (
              <button
                key={method.id}
                type="button"
                disabled={busy}
                className={buttonClass("secondary", "h-10 w-full rounded-xl")}
                onClick={() => onSignInWith(method)}
              >
                <Icon name="lock" size={14} />
                Sign in with {method.name}
              </button>
            ))}
          </div>
          {(ssoAway || (card.presetSsoCode && busy)) && (
            <p role="status" className="mt-2 text-[13px] text-ink-dim">
              {card.presetSsoCode && busy
                ? "Signing you in…"
                : "Finish signing in in your browser. OwnBase opens again when you are done."}
            </p>
          )}
          {ownerPasswordsOnly && (
            <p className="mt-2 text-[13px] text-ink-faint">
              Passwords here sign in only the workspace's owner.
            </p>
          )}
          <div
            aria-hidden="true"
            className="mt-5 flex items-center gap-3 text-[12px] text-ink-faint"
          >
            <span className="h-px flex-1 bg-edge" />
            or
            <span className="h-px flex-1 bg-edge" />
          </div>
        </div>
      )}

      {hasUsers && (
        <div
          {...tabs.listProps}
          className="relative mb-5 flex gap-1 rounded-xl border border-edge bg-ground p-1"
        >
          {/* One thumb that slides to the chosen form, rather than one that blinks across. */}
          <span
            aria-hidden="true"
            className="segment-thumb"
            style={
              {
                "--segments": modes.length,
                "--segment": Math.max(0, (modes as readonly Mode[]).indexOf(mode)),
              } as React.CSSProperties
            }
          />
          {modes.map((m) => (
            <button
              key={m}
              {...tabs.tabProps(m)}
              className={`relative flex-1 rounded-md px-3 py-1.5 text-[13px] font-medium transition-colors ${
                mode === m ? "text-ink" : "text-ink-faint hover:text-ink"
              }`}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
      )}

      <div {...(hasUsers ? tabs.panelProps : {})}>
        {mode === "guest" ? (
          <form onSubmit={(e) => void submit(e)} noValidate className={`space-y-4 ${shake}`}>
            <div>
              <label className={labelCls} htmlFor={`${id}-guest-name`}>
                Display name
              </label>
              <input
                id={`${id}-guest-name`}
                ref={firstField}
                value={displayName}
                onChange={(e) => edit({ displayName: e.target.value })}
                // oxlint-disable-next-line jsx-a11y/autocomplete-valid -- nickname is a valid token in the HTML standard; oxlint's list lacks it
                autoComplete="nickname"
                maxLength={DISPLAY_NAME_MAX}
                aria-describedby={`${id}-guest-name-hint`}
                className={fieldCls}
              />
              <p id={`${id}-guest-name-hint`} className={hintCls}>
                What everyone sees. As a guest you can read and post in public channels for a day.
                Creating an account is optional.
              </p>
            </div>
            <Refusal error={error} />
            <button type="submit" disabled={busy} className={submitCls}>
              <Swap text>{busy ? "Joining…" : "Join as guest"}</Swap>
            </button>
          </form>
        ) : (
          <form onSubmit={(e) => void submit(e)} noValidate className={`space-y-4 ${shake}`}>
            {isFirstUser && mode === "register" && (
              <div>
                <label className={labelCls} htmlFor={`${id}-workspace-name`}>
                  Workspace name <span className="font-normal text-ink-faint">(optional)</span>
                </label>
                <input
                  id={`${id}-workspace-name`}
                  ref={firstField}
                  value={newName}
                  onChange={(e) => edit({ newName: e.target.value })}
                  maxLength={WORKSPACE_NAME_MAX}
                  autoComplete="organization"
                  placeholder="Riley Studio"
                  aria-describedby={`${id}-workspace-name-hint`}
                  className={fieldCls}
                />
                <p id={`${id}-workspace-name-hint`} className={hintCls}>
                  What everyone sees, and what invites say. You can change it later.
                </p>
              </div>
            )}
            <div>
              <label className={labelCls} htmlFor={`${id}-handle`}>
                Username
              </label>
              <input
                id={`${id}-handle`}
                ref={isFirstUser && mode === "register" ? undefined : firstField}
                value={handle}
                onChange={(e) => edit({ handle: e.target.value })}
                autoComplete="username"
                spellCheck={false}
                autoCapitalize="none"
                aria-describedby={mode === "register" ? `${id}-handle-hint` : undefined}
                className={fieldCls}
              />
              {mode === "register" && (
                <p id={`${id}-handle-hint`} className={hintCls}>
                  Lowercase letters and numbers, such as maya or sam.r
                </p>
              )}
            </div>
            {mode === "register" && (
              <div>
                <label className={labelCls} htmlFor={`${id}-display-name`}>
                  Display name
                </label>
                <input
                  id={`${id}-display-name`}
                  value={displayName}
                  onChange={(e) => edit({ displayName: e.target.value })}
                  // oxlint-disable-next-line jsx-a11y/autocomplete-valid -- nickname is a valid token in the HTML standard; oxlint's list lacks it
                  autoComplete="nickname"
                  aria-describedby={`${id}-display-name-hint`}
                  className={fieldCls}
                />
                <p id={`${id}-display-name-hint`} className={hintCls}>
                  What everyone sees. Left empty, it is your username.
                </p>
              </div>
            )}
            <div>
              <label className={labelCls} htmlFor={`${id}-password`}>
                Password
              </label>
              <input
                id={`${id}-password`}
                type="password"
                autoComplete={mode === "register" ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => edit({ password: e.target.value })}
                aria-describedby={mode === "register" ? `${id}-password-hint` : undefined}
                className={fieldCls}
              />
              {mode === "register" && (
                <p id={`${id}-password-hint`} className={hintCls}>
                  At least 8 characters.
                </p>
              )}
            </div>
            {mode === "register" && !isFirstUser && form.requiresInvite && (
              <div>
                <label className={labelCls} htmlFor={`${id}-invite-code`}>
                  Invite code
                </label>
                <input
                  id={`${id}-invite-code`}
                  value={inviteCode}
                  onChange={(e) => edit({ inviteCode: e.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={`${id}-invite-code-hint`}
                  className={`${fieldCls} font-mono`}
                />
                <p id={`${id}-invite-code-hint`} className={hintCls}>
                  Whoever invited you has it. You need one to create an account here.
                </p>
              </div>
            )}
            {mode === "register" && form.requiresClaim && (
              <div>
                <label className={labelCls} htmlFor="workspace-claim-code">
                  Workspace claim code
                </label>
                <input
                  id="workspace-claim-code"
                  type="password"
                  autoComplete="off"
                  value={claimCode}
                  onChange={(e) => edit({ claimCode: e.target.value })}
                  placeholder="Claim code from the host"
                  aria-describedby="workspace-claim-help"
                  spellCheck={false}
                  className={`${fieldCls} font-mono`}
                />
                <p id="workspace-claim-help" className="mt-1 text-xs text-ink-dim">
                  {card.presetClaimCode && claimCode === card.presetClaimCode
                    ? "Filled in from your link. It makes this account the workspace's owner."
                    : 'The claim code is printed in the server\'s log when it starts: look for "Claim code". Enter it here to become the owner. If the desktop app hosts this workspace, create this account on that computer instead. It needs no code there.'}
                </p>
              </div>
            )}
            <Refusal error={error} />
            <button type="submit" disabled={busy} className={submitCls}>
              <Swap text>
                {busy
                  ? "Connecting…"
                  : mode === "login"
                    ? "Sign in"
                    : // Nobody to join yet: the first account sets it up.
                      isFirstUser
                      ? "Create workspace"
                      : "Join workspace"}
              </Swap>
            </button>
            {mode === "login" && (
              <ForgotPassword
                email={card.info.email === true}
                busy={busy}
                onForgot={() => {
                  setError(null);
                  go({ type: "forgot" });
                }}
              />
            )}
          </form>
        )}
      </div>
    </>
  );
}

/**
 * "Forgot your password?": a mailed link where the workspace sends email
 * (G10); otherwise only an admin can reset it, so it says who.
 */
function ForgotPassword(props: { email: boolean; busy: boolean; onForgot: () => void }) {
  if (!props.email)
    return (
      <p className="text-center text-[13px] text-ink-dim">
        Forgot your password? Ask a workspace admin to reset it in People.
      </p>
    );
  return (
    <button type="button" disabled={props.busy} onClick={props.onForgot} className={quietCls}>
      Forgot your password?
    </button>
  );
}

/** The code from the authenticator app, or a recovery code, after the password (E11). */
function SecondStep({
  card,
  id,
  error,
  setError,
  busy,
  setBusy,
  shake,
  attempt,
  go,
  challenge,
  password,
  onExpired,
}: StepContext & {
  challenge: string;
  /** The password just accepted, for an account that must then replace it. */
  password: string;
  /** Too long, or too many wrong codes: back to the password, which is asked again. */
  onExpired: () => void;
}) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [answer, setAnswer] = useState("");

  async function verify(e: React.SubmitEvent) {
    e.preventDefault();
    setError(null);
    const typed = answer.trim();
    if (!typed) {
      setError(
        useRecovery ? "Enter one of your recovery codes." : "Enter the code your app shows.",
      );
      document.getElementById(`${id}-answer`)?.focus();
      return;
    }
    setBusy(true);
    const ticket = ++attempt.current;
    try {
      const result = await new Api(card.url).call(endpoints.signInSecondStep, {
        body: {
          challenge,
          ...(useRecovery ? { recoveryCode: typed } : { code: typed }),
        },
      });
      if (ticket !== attempt.current) return;
      void rememberKnownDevice(
        card.platform.storage,
        card.url,
        result.user.handle,
        result.knownDevice,
      );
      if (result.mustChangePassword) {
        go({ type: "passwordIssued", token: result.token, current: password });
        setBusy(false);
        return;
      }
      const server: SavedServer = {
        url: card.url,
        token: result.token,
        workspaceName: card.info.workspaceName,
        handle: result.user.handle,
        lastUsedAt: Date.now(),
      };
      if (useRecovery) {
        go({ type: "recoveryCodeUsed", server, left: result.recoveryCodesLeft });
        setBusy(false);
        return;
      }
      go({ type: "back" });
      card.onConnected(server);
    } catch (err) {
      if (ticket !== attempt.current) return;
      if (err instanceof ApiError && err.code === "two_step_expired") onExpired();
      setError(errorMessage(err, "login"));
      setBusy(false);
    }
  }

  return (
    <>
      <p className={noteCls}>
        {useRecovery
          ? "Enter one of the recovery codes you saved when you set up two-step sign-in."
          : "This account has two-step sign-in. Enter the 6-digit code your authenticator app shows."}
      </p>
      <form onSubmit={(e) => void verify(e)} noValidate className={`space-y-4 ${shake}`}>
        <div>
          <label className={labelCls} htmlFor={`${id}-answer`}>
            {useRecovery ? "Recovery code" : "Code"}
          </label>
          <input
            id={`${id}-answer`}
            key={useRecovery ? "recovery" : "code"}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- this step replaces the sign-in form, and its field takes focus in its place
            autoFocus
            inputMode={useRecovery ? "text" : "numeric"}
            autoComplete={useRecovery ? "off" : "one-time-code"}
            spellCheck={false}
            autoCapitalize="none"
            maxLength={useRecovery ? 32 : 16}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            className={`${fieldCls} font-mono tracking-widest`}
          />
        </div>
        <Refusal error={error} />
        <button type="submit" disabled={busy} className={submitCls}>
          <Swap text>{busy ? "Checking…" : "Sign in"}</Swap>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setUseRecovery((value) => !value);
            setAnswer("");
            setError(null);
          }}
          className={quietCls}
        >
          {useRecovery ? "Use a code from your app instead" : "Use a recovery code instead"}
        </button>
      </form>
    </>
  );
}

/** Choosing a password of one's own in place of one someone else set. */
function ReplacePasswordStep({
  card,
  id,
  error,
  setError,
  busy,
  setBusy,
  shake,
  attempt,
  token,
  current,
  handle,
}: StepContext & { token: string; current: string; handle: string }) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  async function replacePassword(e: React.SubmitEvent) {
    e.preventDefault();
    setError(null);
    if (newPassword.length < PASSWORD_MIN) {
      setError(`Use at least ${PASSWORD_MIN} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Those two do not match.");
      return;
    }
    if (newPassword === current) {
      setError("Choose something other than the password you were given.");
      return;
    }
    setBusy(true);
    const ticket = ++attempt.current;
    try {
      const api = new Api(card.url, token);
      await api.call(endpoints.changePassword, { body: { currentPassword: current, newPassword } });
      if (ticket !== attempt.current) return;
      card.onConnected({
        url: card.url,
        token,
        workspaceName: card.info.workspaceName,
        handle: handle.trim().toLowerCase(),
        lastUsedAt: Date.now(),
      });
    } catch (err) {
      if (ticket !== attempt.current) return;
      setError(errorMessage(err, "login"));
      setBusy(false);
    }
  }

  return (
    <>
      <p className={noteCls}>
        Someone else set that password for you. Choose your own to finish signing in. The workspace
        stays closed until you do.
      </p>
      <form onSubmit={(e) => void replacePassword(e)} className={`space-y-4 ${shake}`}>
        <div>
          <label className={labelCls} htmlFor={`${id}-new-password`}>
            New password
          </label>
          <input
            id={`${id}-new-password`}
            // eslint-disable-next-line jsx-a11y/no-autofocus -- this step replaces the sign-in form, and its field takes focus in its place
            autoFocus
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            aria-describedby={`${id}-new-password-hint`}
            className={fieldCls}
          />
          <p id={`${id}-new-password-hint`} className={hintCls}>
            At least 8 characters.
          </p>
        </div>
        <div>
          <label className={labelCls} htmlFor={`${id}-confirm-password`}>
            Confirm new password
          </label>
          <input
            id={`${id}-confirm-password`}
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className={fieldCls}
          />
        </div>
        <Refusal error={error} />
        <button type="submit" disabled={busy} className={submitCls}>
          <Swap text>{busy ? "Saving…" : "Set password and continue"}</Swap>
        </button>
      </form>
    </>
  );
}

/** Signed in with a recovery code: how many are left, before going in. */
function RecoveryNoteStep({ left, onContinue }: { left: number; onContinue: () => void }) {
  return (
    <>
      <p role="status" className={noteCls}>
        You signed in with a recovery code.{" "}
        {left === 0 ? "It was your last one." : `You have ${left} left, and each works once.`} If
        your phone is gone, make new codes or set up your authenticator app again in Account
        settings, under Security.
      </p>
      <button
        type="button"
        // eslint-disable-next-line jsx-a11y/no-autofocus -- this step replaces the sign-in form, and its one button takes focus in its place
        autoFocus
        className={submitCls}
        onClick={onContinue}
      >
        Continue
      </button>
    </>
  );
}

const MODES = ["login", "register"] as const;
const GUEST_MODES = ["guest", "login", "register"] as const;
type Mode = (typeof GUEST_MODES)[number];
const MODE_LABELS: Record<Mode, string> = {
  guest: "Join as guest",
  login: "Sign in",
  register: "Create account",
};

function errorMessage(err: unknown, mode: Mode, sent: { inviteCode?: boolean } = {}): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "guest_access_off":
        return "This workspace no longer lets guests in. Sign in or create an account instead.";
      case "guests_full":
        return "Too many guests are here right now. Try again later, or create an account.";
      case "workspace_unclaimed":
        return "This workspace has no owner yet, so guests cannot join it.";
      case "invalid_credentials":
        return "Wrong username or password.";
      case "account_deactivated":
        return "This account is deactivated. Ask an admin of the workspace to reactivate it.";
      case "handle_taken":
        return "That username is taken. Did you mean to sign in?";
      case "invite_required":
        // A code that was good when the link was sent can be withdrawn, used
        // up or run out meanwhile; the server does not say which.
        return sent.inviteCode
          ? "That invite code no longer works. It may have been withdrawn, used up or run out. Ask whoever invited you for a new one."
          : "This workspace needs an invite code to join. Ask whoever invited you for one.";
      case "claim_required":
        return 'The code you entered was not accepted. The claim code is in the server\'s log, after "Claim code". If the desktop app hosts this workspace, create this account on that computer instead.';
      case "sso_required":
        return mode === "register"
          ? "New accounts here are made through the workspace's single sign-on. Use its button above."
          : "This workspace signs people in with its single sign-on. Use its button above.";
      case "invalid_request":
        return mode === "guest"
          ? "Enter a display name of up to 80 characters."
          : mode === "register"
            ? "Usernames are lowercase letters and digits; passwords need 8+ characters."
            : "Check the username and password.";
      case "too_many_requests":
        return "Too many tries for now. Wait a minute, then try again.";
      default:
        break;
    }
    // The server answered, so it was reached: say what it said where it said something.
    if (err.message && err.message !== err.code) return err.message;
    if (err.status >= 500)
      return "The workspace's server ran into a problem. Try again in a moment, and tell whoever runs it if it keeps happening.";
    return "The workspace's server turned that down. Try again, or ask whoever runs it.";
  }
  // No answer came: the request failed on the way, or waited too long.
  if (err instanceof DOMException && err.name === "TimeoutError")
    return "The server took too long to answer. Check the address and your connection, then try again.";
  return "Could not reach the server. Check the address and try again.";
}
