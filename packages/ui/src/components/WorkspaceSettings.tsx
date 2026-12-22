import { useEffect, useId, useRef, useState } from "react";
import { UnsavedGuard } from "../lib/dismissGuard.js";
import {
  holderGroups,
  WORKSPACE_NAME_MAX,
  type AccessPolicy,
  type PermissionHolders,
  type SettingsPanel,
  type WorkspacePermission,
  type WorkspaceCopy,
} from "@ownbase/protocol";
import { ApiError, type WorkspaceState } from "@ownbase/client-core";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { formatBytes, formatTime } from "../lib/format.js";
import { failureText } from "../lib/failure.js";
import { memberNoticeText, UpgradeLink, usePlanMembers } from "./MemberNotice.js";
import { SavedContext, useSaved, useSavedNote } from "../lib/savedNote.js";
import { IconProblem, prepareIcon } from "../lib/iconImage.js";
import { useCurrentWorkspaceIcon } from "../lib/workspaceIcon.js";
import { buttonClass } from "./Button.js";
import { useConfirm } from "./Confirm.js";
import { openCustomEmoji } from "./CustomEmojiHost.js";
import { Icon } from "./Icon.js";
import { JoinPolicyChoice } from "./JoinPolicyChoice.js";
import { MessageRulesSettings } from "./MessageRulesSettings.js";
import { SettingsWindow } from "./SettingsWindow.js";
import { ExtensionPanels, useExtensionPanels } from "./ExtensionPanels.js";
import { AiSettings } from "./AiSettings.js";
import { ExperimentalSettings } from "./ExperimentalSettings.js";
import { GifSettings } from "./GifSettings.js";
import { SharedChannelSettings } from "./SharedChannel.js";
import { GroupPicker } from "./GroupPicker.js";
import { TextField } from "./TextField.js";
import { WelcomeSettings } from "./WelcomeSettings.js";
import { WorkspaceIcon } from "./WorkspaceIcon.js";
import { WorkspaceStorage } from "./WorkspaceStorage.js";

/** The sections of Workspace settings, in the order its tabs show them. */
const SECTIONS = [
  { id: "general", label: "General" },
  { id: "joining", label: "Who can join" },
  { id: "permissions", label: "Permissions" },
  { id: "rules", label: "Message rules" },
  { id: "welcome", label: "Welcome" },
  { id: "gifs", label: "GIFs" },
  { id: "ai", label: "AI" },
  { id: "shared", label: "Shared channels" },
  { id: "storage", label: "Storage" },
  // Only where the server's extensions add settings, for the owner (P9, P12).
  { id: "signin", label: "Sign-in" },
  { id: "compliance", label: "Compliance" },
  // Features still being tried out, for the owner only.
  { id: "experimental", label: "Experimental" },
] as const;
type Section = (typeof SECTIONS)[number]["id"];

/** The tab an extension's panel goes under. */
const sectionOf = (panel: SettingsPanel): Section =>
  panel.section === "compliance" ? "compliance" : "signin";

/** Whether this view is still on screen, for work that finishes after it may have closed. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

/**
 * The workspace's own settings, for its owner and admins (UX-60): its icon,
 * its name and who may join. A window over the workspace, as Account settings
 * is, with its sections on one side and the open one on the other. Choices
 * save as they are made and say so quietly; the name, being typed, has a Save.
 */
export function WorkspaceSettings({
  onClose,
  hostedHere = false,
}: {
  onClose: () => void;
  /** This computer hosts the workspace, so Manage hosting can change who may join too. */
  hostedHere?: boolean;
}) {
  const tabsId = useId();
  const name = useWorkspace((s) => s.workspaceName);
  const [section, setSection] = useState<Section>("general");
  const owner = useWorkspace((s) => s.self?.role === "owner");
  const extensions = useExtensionPanels(owner);
  const added = new Set(extensions.panels.map(sectionOf));
  const sections = SECTIONS.filter((s) =>
    s.id === "experimental"
      ? owner
      : (s.id !== "signin" && s.id !== "compliance") || added.has(s.id),
  );
  const panel = useRef<HTMLDivElement>(null);
  const [saved, markSaved, clearSaved] = useSavedNote();

  function choose(next: Section) {
    if (next === section) return;
    setSection(next);
    clearSaved();
  }

  return (
    <SavedContext.Provider value={markSaved}>
      <SettingsWindow
        title="Workspace settings"
        about={name}
        sections={sections}
        section={section}
        onChoose={choose}
        tabsId={tabsId}
        saved={saved}
        scroller={panel}
        onClose={onClose}
      >
        {section === "general" && (
          <>
            <IconSection />
            <NameSection />
            <PreviewsSection />
            <EmojiAddingSection />
            <PlanSection />
            <CopySection />
          </>
        )}
        {section === "joining" && <JoiningSection hostedHere={hostedHere} />}
        {section === "permissions" && <PermissionsSection />}
        {section === "rules" && <MessageRulesSettings />}
        {section === "welcome" && <WelcomeSettings />}
        {section === "gifs" && <GifSettings />}
        {section === "ai" && <AiSettings />}
        {section === "shared" && <SharedChannelSettings />}
        {section === "storage" && <WorkspaceStorage />}
        {section === "experimental" && owner && <ExperimentalSettings />}
        {(section === "signin" || section === "compliance") && (
          <ExtensionPanels
            panels={extensions.panels.filter((p) => sectionOf(p) === section)}
            onSaved={extensions.reload}
          />
        )}
      </SettingsWindow>
    </SavedContext.Provider>
  );
}

/** What went wrong with the icon, said under its buttons. */
function iconProblem(err: unknown): string {
  if (err instanceof IconProblem) return err.message;
  if (err instanceof ApiError) {
    if (err.code === "admin_only")
      return "Only the workspace's owner and admins can change its icon.";
    if (err.code === "unsupported_icon_type" || err.code === "invalid_icon")
      return "The server could not use that picture. Choose another PNG, JPEG or WebP.";
    if (err.code === "icon_too_large")
      return "That picture is too large for an icon. Choose a simpler one.";
    return failureText("The icon was not changed.", err, "Try again.");
  }
  return "The icon was not changed. Check your connection and try again.";
}

/**
 * The workspace's icon: the one it has, Upload icon to choose a picture,
 * and Remove. A picture is cut to its middle square and sent as soon as it
 * is chosen. Remove asks nothing, since uploading again puts it back.
 */
function IconSection() {
  const client = useClient();
  const saved = useSaved();
  const alive = useAlive();
  const id = useId();
  const name = useWorkspace((s) => s.workspaceName);
  const version = useWorkspace((s) => s.iconVersion);
  const shown = useCurrentWorkspaceIcon();
  const picker = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<"uploading" | "removing" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function choose(file: File) {
    setBusy("uploading");
    setProblem(null);
    let refused: unknown;
    try {
      refused = await client.settings.setWorkspaceIcon(await prepareIcon(file));
    } catch (problem) {
      refused = problem;
    }
    if (!alive.current) return;
    setBusy(null);
    if (!refused) {
      saved();
      return;
    }
    setProblem(iconProblem(refused));
    upload.current?.focus();
  }

  async function remove() {
    if (busy) return;
    setBusy("removing");
    setProblem(null);
    const refused = await client.settings.removeWorkspaceIcon();
    if (!alive.current) return;
    setBusy(null);
    if (refused) {
      setProblem(iconProblem(refused));
      return;
    }
    saved();
    // Remove goes with the icon, so focus stays on the section.
    upload.current?.focus();
  }

  return (
    <section aria-labelledby={`${id}-title`} className="mb-8">
      <h4 id={`${id}-title`} className="mb-2 text-[13px] font-medium text-ink-dim">
        Workspace icon
      </h4>
      <div className="flex items-start gap-4">
        <WorkspaceIcon
          name={name}
          src={shown}
          size={64}
          letters={2}
          className="rounded-2xl text-xl shadow-[0_8px_24px_-12px_rgb(0_0_0/0.5)]"
        />
        <div className="min-w-0 flex-1">
          <p id={`${id}-hint`} className="text-[13px] text-ink-dim">
            Shown next to the workspace&rsquo;s name in the sidebar and on the screen where people
            join. Use a PNG, JPEG or WebP picture. OwnBase crops it to a square.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              ref={upload}
              type="button"
              aria-disabled={busy ? true : undefined}
              aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`}
              onClick={() => {
                if (!busy) picker.current?.click();
              }}
              className={buttonClass("secondary")}
            >
              {busy === "uploading" ? "Uploading…" : "Upload icon"}
            </button>
            {version && (
              <button
                type="button"
                aria-disabled={busy ? true : undefined}
                onClick={() => void remove()}
                className={buttonClass("quiet")}
              >
                {busy === "removing" ? "Removing…" : "Remove"}
              </button>
            )}
          </div>
          {/* Opened by Upload icon, which the keyboard and a touch reach as any button. */}
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Choose a picture for the workspace icon"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared, so choosing the same file again is a choice too.
              event.target.value = "";
              if (file) void choose(file);
            }}
          />
          {problem && (
            <p id={`${id}-problem`} role="alert" className="mt-2 text-sm text-alert">
              {problem}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/** What went wrong renaming, said under the name. */
function renameProblem(err: ApiError): string {
  if (err.code === "invalid_request")
    return `A workspace name has 1 to ${WORKSPACE_NAME_MAX} characters, without tabs or line breaks.`;
  if (err.code === "admin_only") return "Only the workspace's owner and admins can rename it.";
  return failureText("Could not rename the workspace.", err, "Try again.");
}

/** The workspace's name: typed, checked when sent, and kept with Save. */
/** Who renamed the workspace while this admin was editing its name, and what to do. */
function renamedMeanwhile(state: WorkspaceState, name: string): string {
  const by = state.workspaceRenamedBy;
  if (by && by === state.self?.id)
    return `You renamed this workspace to ${name} in another window. Save again to use this name instead.`;
  const who = (by && state.users[by]?.displayName) || "Someone";
  return `${who} renamed this workspace to ${name} while you were editing. Save again to use your name instead.`;
}

function NameSection() {
  const client = useClient();
  const saved = useSaved();
  const alive = useAlive();
  const name = useWorkspace((s) => s.workspaceName);
  const [draft, setDraft] = useState(name);
  /** The name the edit started from, to tell when someone renamed it meanwhile. */
  const [base, setBase] = useState(name);
  const [typed, setTyped] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  // Renamed from elsewhere, by another admin or the host, while nothing is
  // typed here: the field shows the new name rather than an old one to save.
  useEffect(() => {
    if (typed) return;
    setDraft(name);
    setBase(name);
  }, [name, typed]);

  async function save(event: React.SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const next = draft.trim();
    const found = !next
      ? "Give the workspace a name."
      : /\p{Cc}/u.test(draft)
        ? "Remove the tab or line break. A workspace name must fit on one line."
        : null;
    setProblem(found);
    if (found) {
      field.current?.focus();
      return;
    }
    // The server keeps the last name saved, so two admins saving at once
    // would lose one name without a word. This one is asked to save again.
    if (name !== base && next !== name) {
      setBase(name);
      setProblem(renamedMeanwhile(client.state, name));
      field.current?.focus();
      return;
    }
    setBusy(true);
    const kept = await client.settings.renameWorkspace(next);
    if (!alive.current) return;
    setBusy(false);
    if (kept instanceof ApiError) {
      setProblem(renameProblem(kept));
      field.current?.focus();
      return;
    }
    setDraft(kept);
    setBase(kept);
    setTyped(false);
    saved();
  }

  return (
    <section>
      <UnsavedGuard dirty={typed && draft.trim() !== name && !busy} what="the new name" />
      <form onSubmit={(event) => void save(event)} noValidate className="space-y-3">
        <TextField
          ref={field}
          label="Workspace name"
          hint="Everyone in the workspace sees it, and so do people about to join."
          error={problem}
          value={draft}
          maxLength={WORKSPACE_NAME_MAX}
          autoComplete="off"
          onChange={(event) => {
            setDraft(event.target.value);
            setTyped(true);
            setProblem(null);
          }}
        />
        {/* Never off until something is typed: sent empty, the form says what is missing. */}
        <button type="submit" aria-disabled={busy || undefined} className={buttonClass("primary")}>
          {busy ? "Saving…" : "Save"}
        </button>
      </form>
    </section>
  );
}

/**
 * Link previews for new messages (E2), on or off, saved the moment it is
 * changed.
 */
function PreviewsSection() {
  const client = useClient();
  const saved = useSaved();
  const alive = useAlive();
  const current = useWorkspace((s) => s.linkPreviews);
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const shown = choosing ?? current;
  if (shown === null) return null;

  async function change(enabled: boolean) {
    const ticket = ++request.current;
    setChoosing(enabled);
    setError(null);
    const refused = await client.settings.setLinkPreviews(enabled);
    if (!alive.current || ticket !== request.current) return;
    setChoosing(null);
    if (!refused) saved();
    else
      setError(
        refused.code === "admin_only"
          ? "Only the workspace's owner and admins can change link previews."
          : failureText("Link previews were not changed.", refused, "Try again."),
      );
  }

  return (
    <section aria-labelledby="workspace-previews-title" className="mt-8">
      <h4 id="workspace-previews-title" className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Link previews
      </h4>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input
          type="checkbox"
          className="mt-1"
          checked={shown}
          onChange={(event) => void change(event.target.checked)}
        />
        <span>
          Show a preview of web pages linked in messages
          <span className="block text-[13px] text-ink-dim">
            The workspace's server fetches the page and its picture, so nobody's device contacts the
            site. It never fetches addresses on a private or local network. If you turn this off,
            new messages get no previews. Previews already shown stay until their sender removes
            them.
          </span>
        </span>
      </label>
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Who may add custom emoji (J12): every member, or only the owner and
 * admins. Saved as soon as it changes.
 */
function EmojiAddingSection() {
  const client = useClient();
  const saved = useSaved();
  const alive = useAlive();
  const current = useWorkspace((s) => s.emojiAddingAdminsOnly);
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const shown = choosing ?? current;

  async function change(adminsOnly: boolean) {
    const ticket = ++request.current;
    setChoosing(adminsOnly);
    setError(null);
    const refused = await client.settings.setEmojiAdding(adminsOnly);
    if (!alive.current || ticket !== request.current) return;
    setChoosing(null);
    if (!refused) saved();
    else setError(failureText("Who can add emoji was not changed.", refused, "Try again."));
  }

  return (
    <section aria-labelledby="workspace-emoji-title" className="mt-8">
      <h4 id="workspace-emoji-title" className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Custom emoji
      </h4>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input
          type="checkbox"
          className="mt-1"
          checked={shown}
          onChange={(event) => void change(event.target.checked)}
        />
        <span>
          Only admins can add custom emoji
          <span className="block text-[13px] text-ink-dim">
            Everyone can still use the emoji already added. Whoever added one can remove it, and so
            can admins.
          </span>
        </span>
      </label>
      <button type="button" onClick={openCustomEmoji} className={buttonClass("secondary", "mt-3")}>
        Manage custom emoji
      </button>
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * How many members the plan includes and how many there are (P5), when the
 * host set a plan. It stays here while the banner is put away.
 */
function PlanSection() {
  const plan = usePlanMembers();
  if (!plan) return null;
  const { notice, members } = plan;
  const name = notice.planName ? `The ${notice.planName} plan` : "This workspace's plan";
  return (
    <section aria-labelledby="workspace-plan-title" className="mt-8">
      <h4 id="workspace-plan-title" className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Plan
      </h4>
      <p className="text-sm text-ink">
        {members > notice.members
          ? `${memberNoticeText(notice, members)} Nobody is locked out, and people can keep joining.`
          : `${name} includes ${notice.members} members. This workspace has ${members}.`}
        {notice.upgradeUrl && (
          <>
            {" "}
            <UpgradeLink
              href={notice.upgradeUrl}
              className="font-medium underline decoration-ink-faint/60 underline-offset-2 hover:decoration-ink"
            />
          </>
        )}
      </p>
    </section>
  );
}

/** How often a copy being made is asked after. */
const COPY_POLL_MS = 2000;

/**
 * The owner's copy of the whole workspace (P4): made on the server when asked,
 * then downloaded as one zip that `restore --from` puts back, here or on the
 * owner's own server. Nothing for admins or members, or on a server that
 * cannot make one.
 */
function CopySection() {
  const client = useClient();
  const platform = usePlatform();
  const alive = useAlive();
  const owner = useWorkspace((s) => s.self?.role === "owner");
  const [supported, setSupported] = useState(false);
  const [copy, setCopy] = useState<WorkspaceCopy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (!owner) return;
    let stop = false;
    void (async () => {
      const info = await client.serverInfo();
      if (info instanceof ApiError || !info.workspaceCopies) return;
      const copy = await client.admin.workspaceCopy();
      // One that fails is offered again next time the window opens; nothing here is urgent.
      if (stop || copy instanceof ApiError) return;
      setSupported(true);
      setCopy(copy);
    })();
    return () => {
      stop = true;
    };
  }, [client, owner]);

  const making = copy?.state === "making";
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => {
      void client.admin.workspaceCopy().then((copy) => {
        if (alive.current && !(copy instanceof ApiError)) setCopy(copy);
      });
    }, COPY_POLL_MS);
    return () => clearInterval(timer);
  }, [client, making, alive]);

  if (!owner || !supported) return null;

  async function make() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStarted(false);
    const copy = await client.admin.makeWorkspaceCopy();
    if (!alive.current) return;
    setBusy(false);
    if (!(copy instanceof ApiError)) setCopy(copy);
    // These two say what to do in their own words; a full disk answers 507.
    else if (copy.code === "not_enough_space" || copy.code === "copy_downloading")
      setError(copy.message);
    else setError(failureText("The copy was not started.", copy, "Try again."));
  }

  async function download(ready: Extract<WorkspaceCopy, { state: "ready" }>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const url = await client.admin.workspaceCopyUrl(ready.id);
    if (url instanceof ApiError) {
      if (!alive.current) return;
      setBusy(false);
      setError(
        url.code === "no_copy"
          ? "That copy is gone from the server. Make a new one."
          : failureText("The download did not start.", url, "Try again."),
      );
      return;
    }
    try {
      if (!platform.downloadFile) throw new Error("This app cannot save downloads.");
      await platform.downloadFile(url);
      if (alive.current) setStarted(true);
    } catch {
      if (alive.current)
        setError("The download did not start. Check your connection and try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <section aria-labelledby="workspace-copy-title" className="mt-8">
      <h4 id="workspace-copy-title" className="mb-1.5 text-[13px] font-medium text-ink-dim">
        Download a copy
      </h4>
      <p className="text-sm text-ink-dim">
        Everything in this workspace in one zip file: messages, channels, people, files and
        settings. To start it on your own server, run <code>restore --from</code> with the file. The
        file also holds the secret keys apps use and everyone's current sign-ins, so keep it
        somewhere safe.
      </p>
      <div role="status" className="mt-3 text-sm text-ink">
        {copy?.state === "making" && (
          <p>
            Making a copy. A large workspace can take a few minutes. It keeps going if you close
            this window.
          </p>
        )}
        {copy?.state === "ready" && (
          <p>
            Ready: {formatBytes(copy.bytes)}, made at {formatTime(copy.startedAt)}. It stays on the
            server until {formatTime(copy.expiresAt)}.{started && " Your download has started."}
          </p>
        )}
        {copy?.state === "failed" && <p>The copy could not be made: {copy.error}</p>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {copy?.state === "ready" && (
          <button
            type="button"
            className={buttonClass("primary")}
            aria-disabled={busy || undefined}
            onClick={() => void download(copy)}
          >
            Download
          </button>
        )}
        {!making && (
          <button
            type="button"
            className={buttonClass("secondary")}
            aria-disabled={busy || undefined}
            onClick={() => void make()}
          >
            {copy ? "Make a new copy" : "Make a copy"}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Who may join: three rules, each saved the moment it is chosen. */
function JoiningSection({ hostedHere }: { hostedHere: boolean }) {
  const client = useClient();
  const saved = useSaved();
  const confirm = useConfirm();
  const alive = useAlive();
  const current = useWorkspace((s) => s.accessPolicy);
  const guests = useWorkspace(
    (s) => Object.values(s.users).filter((u) => u.role === "guest" && !u.deactivated).length,
  );
  /** A rule chosen and not yet kept, shown meanwhile. */
  const [choosing, setChoosing] = useState<AccessPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const shown = choosing ?? current;

  if (!shown) return null;

  async function choose(next: AccessPolicy) {
    if (next === shown) return;
    // Signing guests out cannot be taken back: they have to join again.
    if (current === "guest_allowed" && next !== "guest_allowed" && guests > 0) {
      const sure = await confirm({
        title: "Sign every guest out?",
        body: `${guests === 1 ? "A guest has" : `${guests} guests have`} joined this workspace. Every guest is signed out right away, and nobody new can join as a guest. Messages from guests stay.`,
        confirmLabel: "Sign guests out",
        destructive: true,
      });
      if (!sure || !alive.current) return;
    }
    const ticket = ++request.current;
    setChoosing(next);
    setError(null);
    const refused = await client.settings.setAccessPolicy(next);
    if (!alive.current || ticket !== request.current) return;
    setChoosing(null);
    if (!refused) saved();
    else
      setError(
        refused.code === "admin_only"
          ? "Only the workspace's owner and admins can change who can join."
          : failureText("Who can join was not changed.", refused, "Try again."),
      );
  }

  return (
    <section aria-label="Who can join">
      <JoinPolicyChoice
        legend="Who can join"
        hint="Your choice applies right away. People already in the workspace stay."
        value={shown}
        onChange={(next) => void choose(next)}
      />
      {current === "guest_allowed" && (
        <p className="mt-3 flex items-start gap-2 text-[13px] text-ink-dim">
          <Icon name="alert" size={14} className="mt-0.5 shrink-0 text-copper" />
          <span>
            Choosing either of the other options signs every guest out right away. Nobody new can
            join as a guest.
          </span>
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {error}
        </p>
      )}
      {hostedHere && (
        <p className="mt-4 flex items-start gap-2 text-[13px] text-ink-faint">
          <Icon name="server" size={14} className="mt-0.5 shrink-0" />
          <span>
            You host this workspace on this computer. When you get a public link in Manage hosting,
            you choose there who can join through it. While the public link is open, Manage hosting
            shows this same setting and can change it.
          </span>
        </p>
      )}
    </section>
  );
}

/** Each thing the workspace can keep to its owner and admins (K23), in the words its choice uses. */
const PERMISSIONS: { id: WorkspacePermission; title: string; hint?: string }[] = [
  { id: "createPublicChannels", title: "Create public channels" },
  { id: "createPrivateChannels", title: "Create private channels" },
  {
    id: "notifyChannel",
    title: "Use @channel and @here",
    hint: "These notify everyone in a channel. A message that uses them without permission is not sent.",
  },
  {
    id: "invitePeople",
    title: "Invite people to the workspace",
    hint: "With Everyone, a member still needs your permission in People to invite. With Owners and admins, members cannot invite, whatever People says, and invite links they made stop working until you choose Everyone again.",
  },
];

/** Who may: everyone, owners and admins, or them and chosen user groups (K33). */
type HoldersKind = "everyone" | "admins" | "groups";
const HOLDERS: { id: HoldersKind; label: string }[] = [
  { id: "everyone", label: "Everyone" },
  { id: "admins", label: "Owners and admins" },
  { id: "groups", label: "Owners, admins and chosen groups" },
];
const kindOf = (holders: PermissionHolders): HoldersKind =>
  typeof holders === "string" ? holders : "groups";
const sameHolders = (a: PermissionHolders, b: PermissionHolders) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Who may do each of four things, each saved the moment it is chosen. */
function PermissionsSection() {
  const client = useClient();
  const saved = useSaved();
  const alive = useAlive();
  const current = useWorkspace((s) => s.workspacePermissions);
  /** Choices made and not yet kept, shown meanwhile. */
  const [choosing, setChoosing] = useState<Partial<typeof current>>({});
  /**
   * Permissions whose chosen-groups choice stays open with no group kept yet:
   * picked before any group is ticked, or after the last is unticked, which
   * keeps it to owners and admins meanwhile.
   */
  const [picking, setPicking] = useState<Partial<Record<WorkspacePermission, true>>>({});
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const shown = { ...current, ...choosing };

  function chooseKind(id: WorkspacePermission, kind: HoldersKind) {
    if (kind === "groups") {
      setPicking((now) => ({ ...now, [id]: true }));
      return;
    }
    setPicking(({ [id]: _closed, ...rest }) => rest);
    void choose(id, kind);
  }

  function chooseGroups(id: WorkspacePermission, groups: string[]) {
    setPicking((now) => ({ ...now, [id]: true }));
    void choose(id, groups.length > 0 ? { groups } : "admins");
  }

  async function choose(id: WorkspacePermission, holders: PermissionHolders) {
    if (sameHolders(holders, shown[id])) return;
    const ticket = ++request.current;
    setChoosing((now) => ({ ...now, [id]: holders }));
    setError(null);
    const refused = await client.settings.setWorkspacePermissions({ [id]: holders });
    if (!alive.current) return;
    setChoosing(({ [id]: _kept, ...rest }) => rest);
    // Kept with a group, the choice shows from what the workspace says.
    if (!refused && typeof holders === "object") setPicking(({ [id]: _shown, ...rest }) => rest);
    if (ticket !== request.current) return;
    if (!refused) saved();
    else setError(failureText("Permissions were not changed.", refused, "Try again."));
  }

  return (
    <section aria-label="Permissions">
      <p className="mb-5 text-sm text-ink-dim">
        Choose who can do each of these. Owners and admins always can, and guests never create
        channels or invite people. Your choice applies right away.
      </p>
      <div className="space-y-6">
        {PERMISSIONS.map((permission) => (
          <fieldset
            key={permission.id}
            aria-describedby={permission.hint ? `${permission.id}-hint` : undefined}
          >
            <legend className="mb-1.5 text-sm font-medium text-ink">{permission.title}</legend>
            {permission.hint && (
              <p id={`${permission.id}-hint`} className="mb-2 text-[13px] text-ink-dim">
                {permission.hint}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {HOLDERS.map((holders) => {
                const chosen =
                  (picking[permission.id] ? "groups" : kindOf(shown[permission.id])) === holders.id;
                return (
                  <label
                    key={holders.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-copper ${
                      chosen
                        ? "border-ink/30 bg-ink/[0.04] text-ink"
                        : "border-edge text-ink-dim hover:border-ink/20"
                    }`}
                  >
                    <input
                      type="radio"
                      name={permission.id}
                      value={holders.id}
                      checked={chosen}
                      onChange={() => chooseKind(permission.id, holders.id)}
                      className="sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                        chosen ? "border-copper" : "border-edge"
                      }`}
                    >
                      {chosen && <span className="fc-fill size-2 rounded-full bg-copper" />}
                    </span>
                    {holders.label}
                  </label>
                );
              })}
            </div>
            {(picking[permission.id] || kindOf(shown[permission.id]) === "groups") && (
              <div className="mt-3">
                <GroupPicker
                  label={`Groups that can ${permission.title[0]!.toLowerCase()}${permission.title.slice(1)}`}
                  chosen={holderGroups(shown[permission.id])}
                  onChange={(groups) => chooseGroups(permission.id, groups)}
                />
                <p className="mt-1.5 text-[12px] text-ink-faint">
                  People in the groups you tick can, as well as owners and admins. Guests in them
                  cannot.
                </p>
              </div>
            )}
          </fieldset>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-4 text-sm text-alert">
          {error}
        </p>
      )}
    </section>
  );
}
