import { useContext, useEffect, useEffectEvent, useId, useMemo, useState } from "react";
import { DEFAULT_WORKSPACE_NAME, isRoom } from "@ownbase/protocol";
import { useToast } from "./Toast.js";
import { useClient, usePlatform, useWorkspace } from "../context.js";
import { ApiError, writeWorkspaceStorage } from "@ownbase/client-core";
import { WorkspaceShellContext } from "../lib/workspaceShell.js";
import { useAccountKey, useAccountRead } from "../lib/accountStorage.js";
import { Icon } from "./Icon.js";

interface Saved {
  dismissed?: boolean;
  /** A huddle leaves nothing behind to look at later, so taking part is noted. */
  huddleTried?: boolean;
  /** Every step listed rather than only the next, as a sidebar category stays open. */
  expanded?: boolean;
  /** A member's steps (K26) that leave nothing to look at later, noted as they happen. */
  helloSaid?: boolean;
  browsed?: boolean;
  appOffered?: boolean;
}

/** Where the desktop app is downloaded, as its own update notices say. */
const DESKTOP_DOWNLOAD_URL = "https://ownbase.site/#download";

/** Where a server is told to take backups by itself. */
const BACKUPS_DOCS_URL =
  "https://docs.ownbase.site/hosting/backups-restore-updates#backups-on-a-schedule";

/**
 * Where the list's last known state is copied, outside the device store and
 * its "ownbase:" names: the store is read after the sidebar is drawn, and a
 * list that appeared only then pushed the channels down under the pointer.
 * The state itself stays in the store; the copy follows it.
 */
export const GETTING_STARTED_COPY_KEY = "ownbase-getting-started";

const KEPT = ["dismissed", "huddleTried", "helloSaid", "browsed", "appOffered"];

/** Only what is kept, so nothing else stored there is drawn from. */
function cleaned(value: unknown): Saved | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const kept: Record<string, boolean> = {};
  for (const [name, mark] of Object.entries(value as Record<string, unknown>))
    if (name === "expanded" ? typeof mark === "boolean" : mark === true && KEPT.includes(name))
      kept[name] = mark as boolean;
  return kept;
}

function copies(): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(GETTING_STARTED_COPY_KEY) ?? "null");
    return all && typeof all === "object" && !Array.isArray(all)
      ? (all as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function keepCopy(key: string, saved: Saved) {
  try {
    localStorage.setItem(
      GETTING_STARTED_COPY_KEY,
      JSON.stringify({ ...copies(), [key]: cleaned(saved) }),
    );
  } catch {
    // Without it the list is drawn once the store is read.
  }
}

const NOTHING_SAVED: Saved = {};
const savedOf = (value: unknown): Saved =>
  value && typeof value === "object" ? (value as Saved) : NOTHING_SAVED;

/** What the browser allows, or whether the desktop app shows its own. */
function notificationsOn(kind: "web" | "desktop"): boolean {
  if (kind === "desktop") return true;
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

/**
 * The owner's backups step, as `step` takes it after its label: whether they
 * are on, and where they are turned on. In the desktop app hosting the
 * workspace, its Automatic backups; for a server, which says whether it takes
 * its own once `ask`ed, how to set them up. Null where nothing can say: until
 * the server answers, and where a desktop app elsewhere keeps them.
 */
function useBackupsStep(
  ask: boolean,
): [done: boolean, action: string, onClick: () => void, href?: string] | null {
  const client = useClient();
  const shell = useContext(WorkspaceShellContext);
  const hosting = shell?.hostedHere ? shell.hostingEntry : undefined;
  const [server, setServer] = useState<boolean | null>(null);
  const askServer = ask && !hosting;
  useEffect(() => {
    if (!askServer) return;
    let alive = true;
    void client.admin.workspaceStatus().then((status) => {
      if (!alive || status instanceof ApiError) return;
      const { backups } = status;
      setServer(backups.enabled || (backups.desktop ? null : false));
    });
    return () => {
      alive = false;
    };
  }, [askServer, client]);
  if (hosting) return [hosting.backsUp === true, "Set up", () => hosting.open("backups")];
  return server === null ? null : [server, "How to", () => {}, BACKUPS_DOCS_URL];
}

interface Step {
  label: string;
  done: boolean;
  action: string;
  onClick: () => void;
  /** Opened in a new tab, the row being a link. */
  href?: string;
}

/**
 * A short list of first steps, ticking each off from what has actually
 * happened, and gone once all have or when put away.
 *
 * Whoever set the workspace up gets theirs: make a channel, bring someone in,
 * turn backups on where it can tell whether they are, turn notifications on,
 * try a huddle, kept per workspace and account on this device. Every other
 * member gets their own (K26): a profile picture, notifications, a hello in
 * #general, a look through the channels, and the desktop app in a browser.
 * Theirs is put away for the account on every device, by the server, and
 * accounts from before it never see it.
 *
 * It sits above the channels, so it shows only the next step: a header with
 * the count and Hide, the progress, and that one row, leaving six channels in
 * sight at 1280 by 720 (UX-20). "All steps" lists the rest, and stays open
 * once opened, as a sidebar category stays folded.
 */
export function GettingStarted(props: {
  onNewChannel: () => void;
  onInvite: () => void;
  /** Account settings, open at notifications or the profile picture. */
  onAccount: (section: "notifications" | "profile") => void;
  /** Workspace settings, where it is named. */
  onNameWorkspace: () => void;
  activeChannelName: string | null;
  onTryHuddle: () => void;
  /** Opens the channel with a hello waiting in its message box, never sent. */
  onSayHello: (channelId: string) => void;
  onBrowseChannels: () => void;
}) {
  const client = useClient();
  const platform = usePlatform();
  const toast = useToast();
  const self = useWorkspace((s) => s.self);
  const channels = useWorkspace((s) => s.channels);
  const users = useWorkspace((s) => s.users);
  const workspaceName = useWorkspace((s) => s.workspaceName);
  const inHuddle = useWorkspace((s) => s.huddle !== null);
  const doneEverywhere = useWorkspace((s) => s.gettingStartedDone);
  const owner = self?.role === "owner";
  const member = self?.role === "member" || self?.role === "admin";
  const general = Object.values(channels).find(
    (c) => c.type === "public" && c.name === "general" && !c.archived,
  );
  // Seen in what #general has loaded, and noted, as older messages unload.
  const helloSeen = useWorkspace(
    (s) =>
      member &&
      !doneEverywhere &&
      !!general &&
      !!s.timelines[general.id]?.ids.some((id) => s.messages[id]?.userId === self.id),
  );
  const key = useAccountKey("getting-started");
  const read = useAccountRead(key, savedOf, NOTHING_SAVED);
  // A press, even on the copy, is newer than any read.
  const [pressed, setPressed] = useState<{ key: string; value: Saved } | null>(null);
  // Drawn from with the sidebar until the store is read. None on a device
  // that has never shown the list, which then appears once it is read; but a
  // member's appears with the snapshot that says it is still to do.
  const copy = useMemo(() => (key ? cleaned(copies()[key.key]) : null), [key]);
  const loaded = key ? (pressed?.key === key.key ? pressed.value : (read ?? null)) : null;
  const current = loaded ?? copy ?? (member ? NOTHING_SAVED : null);
  // Notification permission changes outside the app, so look again on return.
  const [, recheck] = useState(0);
  // How often the whole list has been opened: its rows come in afresh each time.
  const [opened, setOpened] = useState(0);
  const listId = useId();
  const backups = useBackupsStep(owner && !!current && !current.dismissed);

  useEffect(() => {
    if (key && loaded) keepCopy(key.key, loaded);
  }, [key, loaded]);

  const save = (next: Saved) => {
    if (!key) return;
    setPressed({ key: key.key, value: next });
    // Losing this only shows the list again; nothing to report.
    writeWorkspaceStorage(platform, key, next).catch(() => {});
  };

  const note = useEffectEvent((seen: Saved, mark: keyof Saved) => save({ ...seen, [mark]: true }));
  useEffect(() => {
    if (inHuddle && loaded && !loaded.huddleTried) note(loaded, "huddleTried");
  }, [inHuddle, loaded]);
  useEffect(() => {
    if (helloSeen && loaded && !loaded.helloSaid) note(loaded, "helloSaid");
  }, [helloSeen, loaded]);

  useEffect(() => {
    const again = () => recheck((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const steps: Step[] = [];
  // Positional, as nine steps spelling out their keys cost the entry chunk.
  const step = (label: string, done: boolean, action: string, onClick: () => void, href?: string) =>
    steps.push({ label, done, action, onClick, href });
  const notifications = () =>
    step("Turn on notifications", notificationsOn(platform.kind), "Settings", () =>
      props.onAccount("notifications"),
    );
  if (owner && current) {
    const rooms = Object.values(channels).filter((c) => isRoom(c.type) && !c.archived);
    const others = Object.values(users).filter(
      (u) => u.id !== self.id && !u.isBot && !u.deactivated && !u.remote,
    );
    // Asked only while it still has the name it started with: one started
    // with its own name, or since named, has nothing to tick off. First, as an
    // invite says the workspace's name.
    if (workspaceName === DEFAULT_WORKSPACE_NAME)
      step("Name your workspace", false, "Name it", props.onNameWorkspace);
    step(
      "Create a channel",
      rooms.some((c) => c.name !== "general"),
      "New channel",
      props.onNewChannel,
    );
    step("Invite someone", others.length > 0, "Invite", props.onInvite);
    // Losing everything is what hosting it yourself risks most.
    if (backups) step("Turn on backups", ...backups);
    notifications();
    step(
      props.activeChannelName ? `Try a huddle in ${props.activeChannelName}` : "Try a huddle",
      current.huddleTried === true || inHuddle,
      "Start",
      props.onTryHuddle,
    );
  } else if (member && current) {
    step("Add a profile picture", !!self.avatarVersion, "Profile", () =>
      props.onAccount("profile"),
    );
    notifications();
    if (general)
      step("Say hello in #general", current.helloSaid === true || helloSeen, "Write", () =>
        props.onSayHello(general.id),
      );
    step("Look through channels", current.browsed === true, "Browse", () => {
      save({ ...current, browsed: true });
      props.onBrowseChannels();
    });
    // The desktop app has nothing to offer itself.
    if (platform.kind === "web")
      step(
        "Get the desktop app",
        current.appOffered === true,
        "Download",
        () => save({ ...current, appOffered: true }),
        DESKTOP_DOWNLOAD_URL,
      );
  }
  const left = steps.filter((step) => !step.done).length;
  const finished = member && !doneEverywhere && steps.length > 0 && left === 0;
  // Every step done here puts the list away on the account's other devices too.
  useEffect(() => {
    if (finished) void client.setGettingStartedDone(true);
  }, [finished, client]);

  if (!current || left === 0 || (owner ? current.dismissed : doneEverywhere)) return null;

  const done = steps.length - left;
  const expanded = current.expanded === true;
  // Folded, the list is the next step alone: the first one still to do.
  const shown = expanded ? steps : steps.filter((step) => !step.done).slice(0, 1);
  return (
    <section
      aria-labelledby="getting-started-title"
      className="card-warm mb-4 rounded-xl px-2.5 py-2"
    >
      <div className="flex h-6 items-center gap-2">
        <h2 id="getting-started-title" className="min-w-0 truncate text-[13px] font-semibold">
          Getting started
        </h2>
        <p className="tabular shrink-0 text-[11px] text-ink-faint">
          {left} of {steps.length} left
        </p>
        <button
          onClick={() => {
            const before = current;
            // A member's is put away on every device; the owner's on this one.
            const hide = (hidden: boolean) =>
              owner ? save({ ...before, dismissed: hidden }) : client.setGettingStartedDone(hidden);
            void hide(true);
            // Nothing else brings the list back, so a hide by mistake can be undone.
            toast({
              message: "Getting started is hidden.",
              kind: "info",
              action: { label: "Undo", run: () => void hide(false) },
            });
          }}
          className="-mr-1.5 ml-auto h-6 shrink-0 rounded-md px-1.5 text-[12px] text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
        >
          Hide
        </button>
      </div>
      <div className="flex h-6 items-center gap-2">
        <div aria-hidden="true" className="h-1 flex-1 overflow-hidden rounded-full bg-ink/[0.08]">
          <div
            className="h-full origin-left rounded-full bg-copper transition-transform duration-500"
            style={{ transform: `scaleX(${done / steps.length})` }}
          />
        </div>
        {/* Named for what it shows; the chevron says which way it is. */}
        <button
          aria-label="Show all steps"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => {
            if (!expanded) setOpened((n) => n + 1);
            save({ ...current, expanded: !expanded });
          }}
          className="-mr-1.5 flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 text-[12px] text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
        >
          All steps
          <Icon
            name="chevronDown"
            size={12}
            className={`transition-transform duration-150 ${expanded ? "rotate-180" : ""}`}
          />
        </button>
      </div>
      {/* Opened again, its rows drop into place as a sidebar category's do. */}
      <ul key={opened} id={listId} className={`-mx-1.5 ${opened && expanded ? "rows-in" : ""}`}>
        {shown.map((step) => {
          const mark = (
            <span
              aria-hidden="true"
              className={`flex size-4 shrink-0 items-center justify-center rounded-full border ${
                step.done ? "border-transparent bg-online/90 text-ground" : "border-ink-faint/50"
              }`}
            >
              {step.done && <Icon name="check" size={10} strokeWidth={3} />}
            </span>
          );
          // A step done somewhere else, such as a download, is a link there.
          const Row = step.href ? "a" : "button";
          return (
            <li key={step.label} className="text-[13px]">
              {step.done ? (
                <span className="flex h-7 items-center gap-2.5 px-1.5 text-ink-faint line-through decoration-ink-faint/50">
                  {mark}
                  <span className="min-w-0 truncate">
                    {step.label}
                    <span className="sr-only">, done</span>
                  </span>
                </span>
              ) : (
                // The whole row is the step: one target, named for what it does.
                <Row
                  onClick={step.onClick}
                  {...(step.href ? { href: step.href, target: "_blank", rel: "noreferrer" } : {})}
                  aria-label={`${step.action}: ${step.label}`}
                  className="group flex h-7 w-full items-center gap-2.5 rounded-md px-1.5 text-left text-ink-dim transition-colors hover:bg-ink/[0.06] hover:text-ink"
                >
                  {mark}
                  <span className="min-w-0 flex-1 truncate">{step.label}</span>
                  <Icon
                    name="arrow"
                    size={12}
                    className="text-ink-faint opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                </Row>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
