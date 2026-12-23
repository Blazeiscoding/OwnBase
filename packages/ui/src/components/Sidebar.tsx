import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { keepInSight } from "../lib/keepInSight.js";
import { BACK_ONLINE_MS, CONNECTION_NOTICE_MS } from "../lib/online.js";
import {
  channelPermissions,
  isDirect,
  SIDEBAR_SECTIONS_MAX,
  type Channel,
  type ChannelPrefs,
  type ID,
  type SidebarSection,
  type UnreadSummary,
} from "@ownbase/protocol";
import {
  ApiError,
  isSnoozed,
  isUnread,
  waitsForAttention,
  type WorkspaceState,
} from "@ownbase/client-core";
import { useNavigation, useNavigationState } from "../lib/navigation.js";
import { useWorkspaceShell } from "../lib/workspaceShell.js";
import {
  ACCOUNT_MENU,
  WORKSPACE_MENU,
  action,
  menuItems,
  offered,
  runAction,
  useActionContext,
  type ActionContext,
} from "../lib/actions.js";
import {
  shownRow,
  setUnreadOnly,
  sidebarGroups,
  toggleCollapsed,
  useCollapsed,
  useUnreadOnly,
} from "../lib/sidebarLayout.js";
import { protocolMismatch } from "../lib/connection.js";
import { useClient, useSettledWorkspace, useWorkspace } from "../context.js";
import { dueReminderCount, unreadRemovalCount, unreadThreadCount } from "@ownbase/client-core";
import { channelTitle } from "../lib/format.js";
import { listDrafts } from "../lib/drafts.js";
import { useCurrentWorkspaceIcon } from "../lib/workspaceIcon.js";
import { resumeTime, snoozeOptions } from "../lib/snooze.js";
import { shortcutLabel } from "../lib/shortcuts.js";
import { useLongPress } from "../lib/useLongPress.js";
import { useMediaQuery } from "../lib/useMediaQuery.js";
import { TOUCH_QUERY } from "../lib/layout.js";
import { AvatarWithPresence, PresenceDot } from "./Avatar.js";
import { Badge } from "./Badge.js";
import { Icon, type IconName } from "./Icon.js";
import { Tooltip } from "./Tooltip.js";
import { Menu, type MenuItem } from "./Menu.js";
import { CountBadge, Swap, useChanges } from "./Motion.js";
import { WorkspaceIcon } from "./WorkspaceIcon.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { useToast } from "./Toast.js";
import { useShareableServer } from "./ShareableServer.js";
import { failureText } from "../lib/failure.js";
import { useConfirm } from "./Confirm.js";
import { CLEAR_AFTER, STATUS_PRESETS, statusEnd, statusUntil } from "../lib/status.js";
import { huddleNames } from "../lib/huddleView.js";
import { namesList } from "../lib/catchUp.js";
import {
  closeItem,
  moveConversation,
  moveItems,
  muteItem,
  starItem,
  copyLinkItem,
  type Conversation,
} from "../lib/conversationChoices.js";

// Naming a section is now and then, so its window loads on first use (E8).
const SectionNameDialog = lazy(() =>
  import("./SectionNameDialog.js").then((module) => ({ default: module.SectionNameDialog })),
);
// Only an account with a notification schedule (K12) needs its line.
const ScheduleNotice = lazy(() =>
  import("./ScheduleNotice.js").then((module) => ({ default: module.ScheduleNotice })),
);
// Guests alone are offered an account of their own.
const KeepAccountOffer = lazy(() =>
  import("./KeepAccountOffer.js").then((module) => ({ default: module.KeepAccountOffer })),
);

/** What a dragged conversation row carries. */
const DRAG_TYPE = "application/x-ownbase-conversation";

/**
 * What this computer's hosting is doing, for the line under the workspace's
 * name (UX-25), where it replaced a bar along the bottom of the window.
 */
export interface HostingLine {
  /** Hosting, starting, stopping, or what is wrong. */
  text: string;
  state: "live" | "busy" | "trouble";
  /** Something wrong that a screen reader says at once. */
  alert?: boolean;
  /** Opens Manage hosting, on Share on the internet when that is what was asked for. */
  onManage: (section?: "internet") => void;
}

/**
 * Manage hosting wherever this app can host, for the workspace menu and Ctrl+K.
 * The hosting line is there only while something is hosted; this is there
 * before anything is, so hosting is not found only from the join screen.
 */
export interface HostingEntry {
  /** A workspace is hosted here now, so the entry manages it rather than starting one. */
  running: boolean;
  open: (section?: "internet") => void;
}

/**
 * The hosting line: a dot for how it is going, what is happening, and Manage.
 * Manage stretches over the whole line, so any part of it opens Manage hosting;
 * the word alone was too small a target.
 */
export function HostingStatus(props: { hosting: HostingLine; className?: string }) {
  const { hosting } = props;
  return (
    <div
      className={`relative flex items-center gap-2 rounded-lg bg-ink/[0.04] px-2.5 py-1.5 text-[12px] transition-colors hover:bg-ink/[0.07] ${props.className ?? ""}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${
          hosting.state === "trouble"
            ? "bg-alert"
            : hosting.state === "live"
              ? "bg-online"
              : "animate-pulse bg-ink-faint"
        }`}
      />
      <span
        role={hosting.alert ? "alert" : "status"}
        className="min-w-0 flex-1 truncate text-ink-faint"
      >
        {hosting.text}
      </span>
      <button
        type="button"
        onClick={() => hosting.onManage()}
        aria-label="Manage hosting"
        // The button covers the line, so it carries the line's full text too.
        title={hosting.text}
        className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-ink before:absolute before:inset-0 before:rounded-lg before:content-['']"
      >
        Manage
      </button>
    </div>
  );
}

/** A saved sign-in to another workspace, without its credentials. */
export interface OtherWorkspace {
  url: string;
  name: string;
  handle: string;
  /** Its icon as this device keeps it, when it has one. */
  icon?: string | null;
  /** What waits there, when it said (`useOtherWorkspacesUnread`). */
  waiting?: UnreadSummary;
}

/** "Unread mentions", "Unread mentions and due reminders", "A, b and c". */
function wordList(parts: (string | false)[]): string {
  const words = parts.filter((part): part is string => !!part);
  const joined =
    words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

export function Sidebar(props: {
  /** Shown under the Jump button, such as the owner's first steps. */
  gettingStarted?: ReactNode;
}) {
  const nav = useNavigation();
  const shell = useWorkspaceShell();
  const actions = useActionContext();
  const activeChannelId = useNavigationState((s) => s.channelId);
  const openPanel = useNavigationState((s) => s.panel.kind);
  const unreadThreads = useWorkspace((s) => unreadThreadCount(s.threadFollows));
  const dueReminders = useWorkspace(dueReminderCount);
  const removals = useWorkspace(unreadRemovalCount);
  const friendRequests = useWorkspace(
    (s) => s.friends.filter((f) => f.status === "incoming").length,
  );
  const workspaceName = useWorkspace((s) => s.workspaceName);
  const channels = useWorkspace((s) => s.channels);
  // A message, a read and a draft change whole maps of the store, each time.
  // The sidebar takes only what its rows show from them, as strings that stay
  // equal while that does, so a message elsewhere redraws the row it lands in
  // and not the sidebar with every row (O21). Presence is read by each
  // conversation's own mark (DmMark).
  const memberKey = useWorkspace((s) => Object.keys(s.memberships).join(KEY_SEP));
  const unreadKey = useSettledWorkspace((s) => unreadIds(s).join(KEY_SEP));
  // Only direct messages are ordered, and closed, by their latest message.
  const dmSeqKey = useWorkspace((s) => directSeqs(s).join(KEY_SEP));
  const draftKey = useWorkspace((s) => draftIds(s.drafts).join(KEY_SEP));
  const users = useWorkspace((s) => s.users);
  const self = useWorkspace((s) => s.self);
  const guest = self?.role === "guest";
  const connectionLabel = useConnectionLabel();
  const connectionSaid = useConnectionSaid(connectionLabel);

  const invite = action("invite");
  const prefs = useWorkspace((s) => s.prefs);
  const sections = useWorkspace((s) => s.sidebarSections);
  const huddles = useWorkspace((s) => s.huddles);
  const mentionCounts = useWorkspace((s) => s.mentionCounts);
  const blocked = useWorkspace((s) => s.blocked);
  const dndUntil = useWorkspace((s) => s.self?.dndUntil ?? null);
  const snoozed = isSnoozed(dndUntil);
  const schedule = useWorkspace((s) => s.notifySchedule);
  const others = shell.otherWorkspaces;
  const name = workspaceName || "Connecting…";

  const members = useMemo(() => new Set(splitKey(memberKey)), [memberKey]);
  const unreadSet = useMemo(() => new Set(splitKey(unreadKey)), [unreadKey]);
  const draftSet = useMemo(() => new Set(splitKey(draftKey)), [draftKey]);
  const { starred, sectioned, rooms, dms } = useMemo(() => {
    // What sidebarGroups reads of the reads and messages: whether this account
    // is in a conversation, and the latest message of each direct one.
    const memberships: Record<ID, number> = {};
    for (const id of members) memberships[id] = 0;
    const channelLastSeq: Record<ID, number> = {};
    for (const entry of splitKey(dmSeqKey)) {
      const at = entry.lastIndexOf("@");
      channelLastSeq[entry.slice(0, at)] = Number(entry.slice(at + 1));
    }
    return sidebarGroups(
      {
        channels,
        memberships,
        channelLastSeq,
        prefs,
        users,
        self,
        sidebarSections: sections,
        blocked,
        mentionCounts,
      },
      activeChannelId,
    );
  }, [
    channels,
    members,
    dmSeqKey,
    prefs,
    users,
    self,
    sections,
    blocked,
    mentionCounts,
    activeChannelId,
  ]);
  /** The section of this account's a conversation is in, if it is in one it still has. */
  const sectionOf = (id: ID): ID | null => {
    const sectionId = prefs[id]?.sectionId ?? null;
    return sectionId && sectioned.has(sectionId) && !prefs[id]?.starred ? sectionId : null;
  };

  const unread = (id: ID) => unreadSet.has(id);
  const hasDraft = (id: ID) => draftSet.has(id);
  // Muted channels still show unread state, just quietly.
  const isMuted = (id: ID) => prefs[id]?.muted ?? false;
  const huddleWith = (id: ID) => huddleNames(huddles[id] ?? [], users, self?.id);
  const mentions = (id: ID) => mentionCounts[id] ?? 0;
  /** As rowWaits: unread and not muted, or naming this account. */
  const waits = (id: ID) => (unread(id) && !isMuted(id)) || mentions(id) > 0;
  const totalMentions = Object.values(mentionCounts).reduce((sum, n) => sum + n, 0);
  const unreadConversations = useSettledWorkspace(
    (s) => Object.keys(s.memberships).filter((id) => waitsForAttention(s, id, null)).length,
  );

  const collapsed = useCollapsed();
  // How often each category has been opened again: its rows come in afresh each time.
  const [reopened, setReopened] = useState<Record<string, number>>({});
  const toggleSection = (section: string) => {
    if (collapsed.has(section))
      setReopened((was) => ({ ...was, [section]: (was[section] ?? 0) + 1 }));
    toggleCollapsed(section);
  };
  const rowsIn = (section: string) => (reopened[section] ? "rows-in" : "");
  const unreadOnly = useUnreadOnly();
  // A collapsed category still shows where you are and what is waiting, as Discord's do.
  const shown = (section: string, id: ID) =>
    shownRow(collapsed, section, id, activeChannelId, unreadOnly, () => waits(id));
  // Showing unread only, a section with nothing to show goes, header and all.
  const anyShown = (section: string, list: Channel[]) =>
    !unreadOnly || list.some((ch) => shown(section, ch.id));

  const client = useClient();
  const toast = useToast();
  const shareable = useShareableServer();
  const confirm = useConfirm();
  const navRef = useRef<HTMLElement>(null);
  /** A section being named: a new one, which the conversation `moveId` goes into, or one renamed. */
  const [naming, setNaming] = useState<
    { mode: "create"; moveId?: ID } | { mode: "rename"; section: SidebarSection } | null
  >(null);
  /** The conversation row being dragged, and the place it would land now. */
  const dragging = useRef<ID | null>(null);
  const [dropOn, setDropOn] = useState<string | null>(null);
  /**
   * A row starred or unstarred from its own menu moves to another section, and
   * the menu's button goes with it. Focus follows it there, or to the header
   * of a folded section it went into, rather than falling out of the sidebar.
   */
  const moved = useRef<{ id: ID; section: string } | null>(null);
  useEffect(() => {
    const to = moved.current;
    if (!to) return;
    moved.current = null;
    const row = navRef.current?.querySelector<HTMLElement>(`[data-conversation="${to.id}"]`);
    if (row) {
      // A row's buttons are hidden until it holds focus (theme.css), and a
      // hidden button cannot take it, so the row's own button takes it first.
      row.querySelector<HTMLElement>(".channel-row")?.focus();
      row.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    } else {
      navRef.current?.querySelector<HTMLElement>(`[data-section-toggle="${to.section}"]`)?.focus();
    }
  });

  /** Where this conversation's latest message is, read when it is needed rather than watched. */
  const lastSeq = (id: ID) => client.store.getState().channelLastSeq[id] ?? 0;

  /**
   * A row's own menu: Mark as read, Star or Unstar, Mute or Unmute (named by
   * what they do now), Copy link. Made as the menu opens, not for every row
   * each time the sidebar draws.
   */
  function rowMenu(id: ID, label: string): MenuItem[] {
    const ch = channels[id];
    if (!ch) return [];
    const conversation: Conversation = {
      id: ch.id,
      noun: isDirect(ch.type) ? "conversation" : "channel",
    };
    const items: MenuItem[] = [];
    // Read without opening it, as Slack's row menu does.
    if (unread(ch.id) || mentions(ch.id) > 0)
      items.push({
        id: "read",
        label: "Mark as read",
        icon: "check",
        onSelect: () => client.readMarks.markRead(ch.id, lastSeq(ch.id), { explicit: true }),
      });
    const isStarred = prefs[ch.id]?.starred === true;
    const star = starItem(client, toast, conversation, isStarred);
    const to = !isStarred ? "starred" : isDirect(ch.type) ? "dms" : "channels";
    items.push({
      ...star,
      onSelect: () => {
        moved.current = { id: ch.id, section: to };
        star.onSelect();
      },
    });
    const home = isDirect(ch.type) ? "dms" : "channels";
    items.push(
      ...moveItems(
        client,
        toast,
        conversation,
        sections,
        sectionOf(ch.id),
        () => setNaming({ mode: "create", moveId: ch.id }),
        (to) => (moved.current = { id: ch.id, section: to ? `section:${to}` : home }),
      ),
    );
    items.push({
      ...muteItem(client, toast, conversation, isMuted(ch.id)),
      section: true,
    });
    items.push(copyLinkItem(toast, shareable.serverUrl, conversation));
    if (isDirect(ch.type) && prefs[ch.id])
      items.push(closeItem(client, toast, ch.id, lastSeq(ch.id), label));
    return items;
  }

  /**
   * Discord's two actions at the end of a channel's row: invite and settings,
   * before the row's More menu, named here so a row's props stay plain words.
   * Everyone in a public channel is everyone in the workspace, so inviting to
   * one invites to the workspace; a private one is joined by being added.
   */
  function channelActions(ch: Channel): string {
    const kinds: RowActionKind[] = [];
    if (ch.type === "private") {
      if (channelPermissions(self ?? undefined, ch, members.has(ch.id)).invite) kinds.push("add");
    } else if (invite.available(actions)) kinds.push("invite");
    kinds.push("settings");
    return kinds.join(" ");
  }

  function runRowAction(id: ID, kind: RowActionKind) {
    if (kind === "invite") invite.run(actions);
    else
      nav.navigate({ to: "details", channelId: id, tab: kind === "add" ? "members" : undefined });
  }

  // What the rows call back, the same functions from one drawing to the next
  // so a row whose own props did not change is not drawn again. They reach
  // this drawing's state through a ref, and are called only from events.
  const latest = useRef({ rowMenu, runRowAction });
  latest.current = { rowMenu, runRowAction };
  const rowCalls = useMemo<RowCalls>(
    () => ({
      open: (id) => nav.navigate({ to: "conversation", channelId: id }),
      action: (id, kind) => latest.current.runRowAction(id, kind),
      menu: (id, label) => latest.current.rowMenu(id, label),
      // A row a pointer can drag to a section, Starred or back home (E8).
      dragStart: (id, event) => {
        dragging.current = id;
        event.dataTransfer.setData(DRAG_TYPE, id);
        event.dataTransfer.effectAllowed = "move";
      },
      dragEnd: () => {
        dragging.current = null;
        setDropOn(null);
      },
    }),
    [nav],
  );

  /**
   * What landing a dragged conversation on a place does (E8): into a section,
   * Starred, or back to Channels or Direct messages; null where it is already,
   * or cannot go.
   */
  function dropPatch(place: string, id: ID): Partial<ChannelPrefs> | null {
    const ch = channels[id];
    if (!ch) return null;
    const isStarred = prefs[id]?.starred === true;
    const now = sectionOf(id);
    if (place === "starred") return !isStarred ? { starred: true } : null;
    if (place === "channels" || place === "dms") {
      if (place !== (isDirect(ch.type) ? "dms" : "channels") || (!isStarred && !now)) return null;
      return { starred: false, sectionId: null };
    }
    const sectionId = place.slice("section:".length);
    return now === sectionId ? null : { starred: false, sectionId };
  }

  /** Makes a section header and its rows a place a dragged conversation can land. */
  function dropZone(place: string) {
    return {
      "data-drop-place": place,
      "data-drop-over": dropOn === place || undefined,
      onDragOver: (event: React.DragEvent) => {
        const id = dragging.current;
        if (!id || !dropPatch(place, id)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        if (dropOn !== place) setDropOn(place);
      },
      onDragLeave: (event: React.DragEvent) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropOn((now) => (now === place ? null : now));
      },
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        const id = event.dataTransfer.getData(DRAG_TYPE) || dragging.current;
        dragging.current = null;
        setDropOn(null);
        const patch = id ? dropPatch(place, id) : null;
        if (!id || !patch) return;
        moved.current = { id, section: place };
        const conversation: Conversation = {
          id,
          noun: isDirect(channels[id]!.type) ? "conversation" : "channel",
        };
        if (patch.starred) {
          starItem(client, toast, conversation, false).onSelect();
        } else moveConversation(client, toast, conversation, patch.sectionId ?? null);
      },
      className: "rounded-lg transition-colors data-[drop-over]:bg-copper/[0.09]",
    };
  }

  /** A section's own menu: rename it, move it up or down, delete it. */
  function sectionMenu(section: SidebarSection, index: number): RowMenu {
    const list = sections;
    const order = (to: number) => {
      const ids = list.map((s) => s.id).filter((id) => id !== section.id);
      ids.splice(to, 0, section.id);
      void client.preferences.orderSidebarSections(ids).then((error) => {
        if (error)
          toast({
            message: failureText("Could not move that section. The order did not change.", error),
          });
      });
    };
    const items: MenuItem[] = [
      {
        id: "rename",
        label: "Rename section…",
        icon: "edit",
        onSelect: () => setNaming({ mode: "rename", section }),
      },
    ];
    if (index > 0)
      items.push({
        id: "up",
        label: "Move up",
        icon: "chevronUp",
        onSelect: () => order(index - 1),
      });
    if (index < list.length - 1)
      items.push({
        id: "down",
        label: "Move down",
        icon: "chevronDown",
        onSelect: () => order(index + 1),
      });
    items.push({
      id: "delete",
      label: "Delete section…",
      icon: "trash",
      destructive: true,
      section: true,
      onSelect: () => void deleteSection(),
    });
    return { label: section.name, items };

    async function deleteSection() {
      const count = sectioned.get(section.id)?.length ?? 0;
      const sure = await confirm({
        title: `Delete ${section.name}?`,
        body:
          count === 0
            ? "This removes the section from your sidebar."
            : `Its ${count === 1 ? "conversation goes" : `${count} conversations go`} back to Channels and Direct messages.`,
        confirmLabel: "Delete section",
        destructive: true,
      });
      if (!sure) return;
      const error = await client.preferences.deleteSidebarSection(section.id);
      if (error) toast({ message: failureText("Could not delete that section.", error) });
    }
  }

  /** A conversation's row, in plain values, so it is drawn again only when what it shows changes. */
  function row(ch: Channel) {
    const direct = isDirect(ch.type);
    return (
      <ChannelRow
        key={ch.id}
        id={ch.id}
        active={ch.id === activeChannelId}
        unread={unread(ch.id)}
        muted={isMuted(ch.id)}
        draft={hasDraft(ch.id)}
        huddle={huddleWith(ch.id).join("\n")}
        mentions={mentions(ch.id)}
        calls={rowCalls}
        actions={direct ? "" : channelActions(ch)}
        mark={
          direct
            ? "direct"
            : ch.sharing && !ch.sharing.ended
              ? // Shared with another workspace (K32), whatever else it is.
                "shared"
              : // An announcement channel (K23), private or not.
                ch.whoCanPost === "managers"
                ? "announcement"
                : ch.type === "private"
                  ? "private"
                  : "public"
        }
        with={
          direct
            ? (ch.memberIds ?? []).filter((id) => id !== self?.id).join(" ")
            : (ch.sharing?.workspace ?? "")
        }
        label={direct ? channelTitle(ch, users, self?.id) : ch.name}
      />
    );
  }

  return (
    <nav
      ref={navRef}
      aria-label="Workspace navigation"
      // On a phone this is a drawer, closed by the time a panel opened from it
      // closes; focus then goes to the button that opens the drawer.
      data-focus-fallback="open-navigation"
      className="workspace-sidebar flex h-full shrink-0 flex-col bg-deep"
    >
      <div className="flex min-h-0 flex-1">
        <WorkspaceRail
          name={name}
          unread={totalMentions}
          others={others}
          place={shell.railPlace}
          onOpen={shell.onOpenWorkspace}
          onAdd={shell.onLeaveWorkspace}
        />
        <div className="sidebar-column flex min-w-0 flex-col">
          <header className="titlebar-drag flex h-12 shrink-0 items-center px-2 shadow-[0_1px_0_var(--color-edge)]">
            <h1 className="min-w-0 flex-1 text-[15px] font-semibold">
              <WorkspaceMenu
                name={name}
                others={others}
                onOpen={shell.onOpenWorkspace}
                onAdd={shell.onLeaveWorkspace}
                actions={actions}
              />
            </h1>
          </header>
          {/* Always there, and only its words change: a status region made
              together with its words is often not read out (see Toast). */}
          <p role="status" className="sr-only">
            {connectionSaid}
          </p>
          {connectionLabel && (
            <p
              // Said by the region above.
              aria-hidden="true"
              className="mx-2 mt-2 flex items-center gap-2 rounded-lg bg-copper/10 px-2.5 py-1.5 text-[12px] font-medium text-copper"
            >
              <span className="fc-fill size-1.5 shrink-0 animate-pulse rounded-full bg-copper" />
              <Swap on={connectionLabel} text className="min-w-0">
                <span className="block truncate first-letter:uppercase">{connectionLabel}</span>
              </Swap>
            </p>
          )}
          {shell.hosting && <HostingStatus hosting={shell.hosting} className="mx-2 mt-2" />}

          <div className="flex gap-1 px-2 pb-1 pt-2.5">
            {/* Its words and shortcut are on the button already, so it needs no
              hint. A tooltip would also open when the phone drawer puts focus
              here, and take the Escape meant to close the drawer. */}
            <button
              onClick={() => nav.navigate({ to: "dialog", dialog: { kind: "switcher" } })}
              data-drawer-focus
              aria-keyshortcuts="Control+K Meta+K"
              className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-ink/[0.06] px-2.5 text-[13px] text-ink-faint transition-colors hover:bg-ink/[0.09] hover:text-ink-dim"
            >
              <Icon name="search" size={14} />
              <span className="flex-1 text-left">Jump to…</span>
              <kbd aria-hidden="true" className="font-sans text-[11px] tracking-wide">
                {shortcutLabel("Mod+K")}
              </kbd>
            </button>
            <Tooltip label="Unread only" keys={shortcutLabel("Mod+Shift+A")}>
              <button
                aria-label="Unread only"
                aria-pressed={unreadOnly}
                aria-keyshortcuts="Control+Shift+A Meta+Shift+A"
                onClick={() => setUnreadOnly(!unreadOnly)}
                className="touch-target flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink/[0.06] text-ink-faint transition-colors hover:bg-ink/[0.09] hover:text-ink-dim aria-pressed:bg-copper/15 aria-pressed:text-copper"
              >
                <Icon name="filter" size={15} />
              </button>
            </Tooltip>
          </div>

          <div className="sidebar-scroll flex-1 overflow-y-auto px-2 pb-3 pt-1.5">
            {props.gettingStarted}
            <ul className="mb-4 space-y-px">
              <li>
                <NavRow
                  icon="activity"
                  label="Activity"
                  onClick={() => runAction(actions, "activity")}
                  open={openPanel === "activity"}
                >
                  {totalMentions + dueReminders + removals > 0 ? (
                    <Badge
                      label={wordList([
                        totalMentions > 0 && "unread mentions",
                        dueReminders > 0 && "due reminders",
                        removals > 0 && "channels you were removed from",
                      ])}
                      count={totalMentions + dueReminders + removals}
                    />
                  ) : (
                    <Badge tone="quiet" label="Unread conversations" count={unreadConversations} />
                  )}
                </NavRow>
              </li>
              <li>
                <NavRow
                  icon="thread"
                  label="Threads"
                  onClick={() => runAction(actions, "threads")}
                  open={openPanel === "threads"}
                >
                  <Badge tone="quiet" label="Threads with unread replies" count={unreadThreads} />
                </NavRow>
              </li>
              <li>
                <NavRow
                  icon="bookmark"
                  label="Saved"
                  onClick={() => runAction(actions, "saved")}
                  open={openPanel === "saved"}
                />
              </li>
              {/* Only while its panel is open, as Drafts: a row always there
                would cost a channel's place beside Getting started (UX-20).
                The palette, a conversation's menu and the address reach it. */}
              {openPanel === "files" && (
                <li>
                  <NavRow
                    icon="file"
                    label="Files"
                    onClick={() => runAction(actions, "files")}
                    open={openPanel === "files"}
                  />
                </li>
              )}
              <DraftsNavRow
                channels={channels}
                activeChannelId={activeChannelId}
                open={openPanel === "drafts"}
                onClick={() => runAction(actions, "drafts")}
              />
            </ul>

            {unreadOnly && (
              <p className="mb-3 flex items-center gap-2 px-2 text-[13px] text-ink-faint">
                <span className="min-w-0 flex-1">
                  {[...starred, ...[...sectioned.values()].flat(), ...rooms, ...dms].some((ch) =>
                    waits(ch.id),
                  )
                    ? "Showing unread only."
                    : "All caught up."}
                </span>
                <button
                  onClick={() => setUnreadOnly(false)}
                  className="shrink-0 rounded font-medium text-copper hover:underline"
                >
                  Show all
                </button>
              </p>
            )}

            {/* Shown while it holds something, or while a row is dragged that it could take. */}
            {(starred.length > 0 || dropOn !== null) && anyShown("starred", starred) && (
              <div {...dropZone("starred")}>
                <SectionHeader
                  label="Starred"
                  section="starred"
                  collapsed={collapsed.has("starred")}
                  onToggle={() => toggleSection("starred")}
                  actions={[]}
                />
                <ul key={reopened.starred} className={`mb-4 space-y-px ${rowsIn("starred")}`}>
                  {starred.filter((ch) => shown("starred", ch.id)).map(row)}
                </ul>
              </div>
            )}

            {sections.map((section, index) => {
              const place = `section:${section.id}`;
              const inIt = sectioned.get(section.id) ?? [];
              if (!anyShown(place, inIt)) return null;
              return (
                <div key={section.id} {...dropZone(place)}>
                  <SectionHeader
                    label={section.name}
                    section={place}
                    collapsed={collapsed.has(place)}
                    onToggle={() => toggleSection(place)}
                    actions={[]}
                    menu={sectionMenu(section, index)}
                  />
                  {inIt.length === 0 && !collapsed.has(place) && (
                    <p className="mb-3 px-2 text-[13px] text-ink-faint">
                      Drag a conversation here, or choose Move to in its menu.
                    </p>
                  )}
                  <ul
                    key={reopened[place]}
                    className={`${inIt.length > 0 ? "mb-4" : ""} space-y-px ${rowsIn(place)}`}
                  >
                    {inIt.filter((ch) => shown(place, ch.id)).map(row)}
                  </ul>
                </div>
              );
            })}

            {anyShown("channels", rooms) && (
              <div {...dropZone("channels")}>
                <SectionHeader
                  label="Channels"
                  section="channels"
                  collapsed={collapsed.has("channels")}
                  onToggle={() => toggleSection("channels")}
                  actions={[
                    {
                      label: "Browse channels",
                      icon: "compass",
                      onClick: () => runAction(actions, "browse"),
                    },
                    ...(offered(actions, "new-channel")
                      ? [
                          {
                            label: "New channel",
                            icon: "plus" as const,
                            onClick: () => runAction(actions, "new-channel"),
                          },
                        ]
                      : []),
                  ]}
                />
                <ul key={reopened.channels} className={`mb-4 space-y-px ${rowsIn("channels")}`}>
                  {rooms.filter((ch) => shown("channels", ch.id)).map(row)}
                </ul>
              </div>
            )}

            {anyShown("dms", dms) && (
              <div {...dropZone("dms")}>
                {offered(actions, "new-message") && (
                  <SectionHeader
                    label="Direct messages"
                    section="dms"
                    collapsed={collapsed.has("dms")}
                    onToggle={() => toggleSection("dms")}
                    actions={[
                      {
                        label: "Friends",
                        icon: "friends",
                        onClick: () => nav.navigate({ to: "dialog", dialog: { kind: "friends" } }),
                        badge: friendRequests,
                      },
                      {
                        label: "New message",
                        icon: "plus",
                        onClick: () => runAction(actions, "new-message"),
                      },
                    ]}
                  />
                )}
                <ul key={reopened.dms} className={`space-y-px ${rowsIn("dms")}`}>
                  {dms.filter((ch) => shown("dms", ch.id)).map(row)}
                </ul>
              </div>
            )}
            {/* For someone with nobody to talk to yet; starred ones still count. */}
            {!unreadOnly &&
              dms.length === 0 &&
              !starred.some((ch) => isDirect(ch.type)) &&
              offered(actions, "new-message") && (
                <button
                  onClick={() => runAction(actions, "new-message")}
                  className="group mt-1 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink"
                >
                  <span className="flex size-5 items-center justify-center rounded-full border border-dashed border-ink-faint/60 group-hover:border-ink-dim">
                    <Icon name="plus" size={12} />
                  </span>
                  Send someone a message
                </button>
              )}
          </div>
        </div>
      </div>
      {naming && (
        <Suspense fallback={null}>
          <SectionNameDialog
            title={naming.mode === "create" ? "New section" : "Rename section"}
            submitLabel={naming.mode === "create" ? "Create section" : "Rename"}
            initial={naming.mode === "rename" ? naming.section.name : ""}
            onClose={() => setNaming(null)}
            onSubmit={async (name) => {
              if (naming.mode === "rename") {
                const error = await client.preferences.renameSidebarSection(
                  naming.section.id,
                  name,
                );
                return error && failureText("Could not rename the section.", error);
              }
              const made = await client.preferences.createSidebarSection(name);
              if (made instanceof ApiError)
                return sections.length >= SIDEBAR_SECTIONS_MAX
                  ? `A sidebar keeps at most ${SIDEBAR_SECTIONS_MAX} sections. Delete one to make another.`
                  : failureText("Could not create the section.", made);
              const moveId = naming.moveId;
              if (moveId && channels[moveId]) {
                moved.current = { id: moveId, section: `section:${made.id}` };
                moveConversation(
                  client,
                  toast,
                  {
                    id: moveId,
                    noun: isDirect(channels[moveId]?.type) ? "conversation" : "channel",
                  },
                  made.id,
                );
              }
              return null;
            }}
          />
        </Suspense>
      )}
      {guest && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <KeepAccountOffer onKeep={() => runAction(actions, "create-account")} />
          </Suspense>
        </ErrorBoundary>
      )}
      {/* Discord's floating panel: you, across the foot of the rail and the list. */}
      <footer className="user-panel m-2 mt-0 shrink-0 rounded-xl border border-edge bg-raised p-1.5 shadow-[0_8px_24px_-12px_rgb(0_0_0/0.5)]">
        {snoozed ? (
          <SnoozedNotice until={dndUntil!} />
        ) : (
          schedule && (
            <Suspense fallback={null}>
              <ScheduleNotice schedule={schedule} />
            </Suspense>
          )
        )}
        <div className="flex items-center gap-0.5">
          <AccountMenu />
          {!snoozed && <SnoozeControl />}
          {offered(actions, "account-settings") && (
            <Tooltip label="Settings">
              <button
                onClick={() => runAction(actions, "account-settings")}
                aria-label="Settings"
                className="group/gear flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
              >
                <Icon
                  name="settings"
                  size={17}
                  className="transition-transform duration-300 group-hover/gear:rotate-45"
                />
              </button>
            </Tooltip>
          )}
        </div>
      </footer>
    </nav>
  );
}

/** Joins the ids a sidebar key is made of; no id holds it. */
const KEY_SEP = "\n";

function splitKey(key: string): string[] {
  return key ? key.split(KEY_SEP) : [];
}

/** The conversations with messages this account has not read, in the store's order. */
function unreadIds(s: WorkspaceState): ID[] {
  return Object.keys(s.memberships).filter((id) => isUnread(s, id));
}

/** Each direct conversation's latest message, as `id@seq`. */
function directSeqs(s: WorkspaceState): string[] {
  const out: string[] = [];
  for (const id of Object.keys(s.memberships)) {
    const ch = s.channels[id];
    if (ch && isDirect(ch.type)) out.push(`${id}@${s.channelLastSeq[id] ?? 0}`);
  }
  return out;
}

/** The drafts that hold words, by key: a conversation's own is its id. */
function draftIds(drafts: Record<string, string>): string[] {
  return Object.keys(drafts).filter((key) => !!drafts[key]);
}

/**
 * Drafts, among the sidebar's own places, with its count. It alone watches
 * every saved draft, so a draft saved as someone types redraws this row only.
 * Shown while there are drafts outside the open conversation, or while its
 * panel is open: an empty row would cost a channel's place beside Getting
 * started (UX-20). The palette and the address reach the panel always.
 */
function DraftsNavRow(props: {
  channels: Record<ID, Channel>;
  activeChannelId: ID | null;
  open: boolean;
  onClick: () => void;
}) {
  const drafts = useWorkspace((s) => s.drafts);
  const settled = useWorkspace((s) => s.status === "online");
  const { channels, activeChannelId } = props;
  const { draftCount, draftsElsewhere } = useMemo(() => {
    const all = listDrafts(drafts, {}, channels, settled);
    return {
      draftCount: all.length,
      // What is being written in the open conversation is in front of its
      // writer; counted for the row's place, it slid every row below down
      // on the first letter typed.
      draftsElsewhere: all.filter((draft) => draft.place.channelId !== activeChannelId).length,
    };
  }, [drafts, channels, settled, activeChannelId]);
  if (draftsElsewhere === 0 && !props.open) return null;
  return (
    <li>
      <NavRow icon="edit" label="Drafts" onClick={props.onClick} open={props.open}>
        <Badge tone="quiet" label="Unsent drafts" count={draftCount} />
      </NavRow>
    </li>
  );
}

/** What the connection is doing, while it is not simply online. */
function useConnectionLabel(): string | null {
  const status = useWorkspace((s) => s.status);
  const serverProtocol = useWorkspace((s) => s.serverProtocolVersion);
  if (status === "online") return null;
  if (status === "reconnecting" || status === "connecting") return "reconnecting…";
  if (status === "auth_failed") return "signed out";
  if (status === "protocol_mismatch") return protocolMismatch(serverProtocol).short;
  if (status === "password_change_required") return "Choose a new password to carry on";
  return "offline";
}

/**
 * What the sidebar's status region says: what is wrong with the connection,
 * or, for a moment once a dropped connection is back, that it is. Not on
 * first connecting, which is no news, and not after a drop long enough for
 * the message box's own notice, which says it there (ConnectionNotice):
 * a phone hides the sidebar in its drawer, and one "Back online" is enough.
 */
function useConnectionSaid(label: string | null): string {
  const online = useWorkspace((s) => s.status === "online");
  const [back, setBack] = useState(false);
  const seenOnline = useRef(false);
  /** When a connection that had been made dropped, while it is down. */
  const droppedAt = useRef<number | null>(null);
  useEffect(() => {
    if (!online) {
      if (seenOnline.current && droppedAt.current === null) droppedAt.current = Date.now();
      setBack(false);
      return;
    }
    seenOnline.current = true;
    const dropped = droppedAt.current;
    droppedAt.current = null;
    if (dropped === null || Date.now() - dropped >= CONNECTION_NOTICE_MS) return;
    setBack(true);
    const timer = setTimeout(() => setBack(false), BACK_ONLINE_MS);
    return () => clearTimeout(timer);
  }, [online]);
  return label ?? (back ? "Back online" : "");
}

/** One of the sidebar's own places, above the channels. */
function NavRow(props: {
  icon: IconName;
  label: string;
  onClick: () => void;
  /** Its panel is open beside the conversation. */
  open?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      onClick={props.onClick}
      aria-current={props.open ? "true" : undefined}
      className={`flex h-[34px] w-full items-center gap-3 rounded-lg px-2 text-[15px] font-medium transition-colors ${
        props.open
          ? "channel-row-active text-ink"
          : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink-dim"
      }`}
    >
      <Icon name={props.icon} size={18} className={props.open ? "text-copper" : "text-ink-faint"} />
      <span className="min-w-0 flex-1 truncate text-left">{props.label}</span>
      {props.children}
    </button>
  );
}

/**
 * Discord's rail of servers, for OwnBase's workspaces: this one, marked as on
 * screen, then this device's other saved sign-ins, then a way to add one.
 * The same choices as the menu on the workspace's name, one click away.
 */
function WorkspaceRail(props: {
  name: string;
  unread: number;
  others: OtherWorkspace[];
  /** Where this workspace sits among the others. */
  place: number;
  onOpen?: (url: string) => void;
  onAdd: () => void;
}) {
  const icon = useCurrentWorkspaceIcon();
  const place = Math.min(props.place, props.others.length);
  const other = (w: OtherWorkspace) => (
    <RailItem
      key={w.url}
      label={`${w.name} · @${w.handle}${waitingWords(w.waiting)}`}
      title={w.name}
      icon={w.icon}
      badge={w.waiting?.mentions}
      unread={!!w.waiting?.unread}
      onClick={() => props.onOpen?.(w.url)}
    />
  );
  return (
    <div
      role="group"
      aria-label="Workspaces"
      className="workspace-rail titlebar-drag flex w-[72px] shrink-0 flex-col items-center gap-2 overflow-y-auto pb-3 pt-3"
    >
      {props.others.slice(0, place).map(other)}
      <RailItem label={props.name} current badge={props.unread} icon={icon} />
      {props.others.slice(place).map(other)}
      <span aria-hidden="true" className="h-0.5 w-8 shrink-0 rounded-full bg-edge" />
      <div className="group relative flex w-full justify-center">
        <Tooltip label="Add or join a workspace" side="right">
          <button
            onClick={props.onAdd}
            aria-label="Add or join a workspace"
            className="squircle flex size-12 items-center justify-center bg-raised text-ink-dim hover:bg-lifted hover:text-ink"
          >
            <Icon name="plus" size={22} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

/** What waits in another workspace, said after its name to a screen reader. */
function waitingWords(waiting: UnreadSummary | undefined): string {
  if (!waiting) return "";
  if (waiting.mentions > 0)
    return `, ${waiting.mentions} ${waiting.mentions === 1 ? "mention" : "mentions"}`;
  return waiting.unread ? ", unread messages" : "";
}

function RailItem(props: {
  /** What it is called to a screen reader. */
  label: string;
  /** What its initials and tooltip are made from; the label when absent. */
  title?: string;
  /** The workspace's icon, when it has one to show; its coloured square when not. */
  icon?: string | null;
  current?: boolean;
  badge?: number;
  /** Something unread waits there: Discord's nub beside it. */
  unread?: boolean;
  onClick?: () => void;
}) {
  const title = props.title ?? props.label;
  return (
    <div className="group relative flex w-full justify-center">
      {/* Discord's pill: a bar for the workspace on screen, a nub when pointed at. */}
      <span
        aria-hidden="true"
        className="rail-pill"
        data-state={props.current ? "current" : props.unread ? "unread" : undefined}
      />
      <Tooltip label={title} side="right">
        <button
          onClick={props.onClick}
          aria-label={props.label}
          aria-current={props.current ? "page" : undefined}
          className="squircle relative flex size-12 shrink-0 select-none items-center justify-center text-[15px] font-semibold text-white"
        >
          <WorkspaceIcon
            name={title}
            src={props.icon}
            size={48}
            letters={2}
            className="rounded-[inherit]"
          />
          <CountBadge
            count={props.badge ?? 0}
            aria-hidden="true"
            className="badge-mention absolute -bottom-1 -right-1 min-w-5 rounded-full px-1 text-center text-[11px] font-semibold leading-4 ring-4 ring-deep"
          />
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * The workspace's name, at the top of the sidebar, opens what concerns the
 * workspace: bringing people in, running it, and moving to another one.
 * Two sign-ins to workspaces with the same name are told apart by the
 * account and the address.
 */
function WorkspaceMenu(props: {
  name: string;
  others: OtherWorkspace[];
  onOpen?: (url: string) => void;
  onAdd: () => void;
  actions: ActionContext;
}) {
  const items = menuItems(WORKSPACE_MENU, props.actions);
  // Reports waiting for an admin, which the menu's trigger shows as a dot.
  const waiting = items.some((item) => item.id === "reports")
    ? (props.actions.state.openReports ?? 0)
    : 0;
  const names = props.others.map((w) => w.name);
  props.others.forEach((w, i) => {
    const shared = names.filter((n) => n === w.name).length > 1 || w.name === props.name;
    items.push({
      id: w.url,
      label: `${w.name} · @${w.handle}${shared ? ` · ${w.url.replace(/^https?:\/\//, "")}` : ""}`,
      section: i === 0 ? "Switch to" : undefined,
      onSelect: () => props.onOpen?.(w.url),
    });
  });
  items.push({
    id: "add",
    label: "Add or join a workspace…",
    icon: "plus",
    section: props.others.length === 0 ? true : undefined,
    onSelect: props.onAdd,
  });
  return (
    <Menu
      label="Workspace"
      triggerLabel={`${props.name}, workspace menu${
        waiting ? `, ${waiting} reported ${waiting === 1 ? "message" : "messages"} waiting` : ""
      }`}
      items={items}
      align="start"
      // Wider than the sidebar's 224: "Reported messages" and its "1 waiting" were
      // cut to "Reported me…".
      width={256}
      triggerClassName="group/ws flex h-9 w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-ink/[0.06]"
      triggerContent={
        <>
          <span className="min-w-0 flex-1 truncate">{props.name}</span>
          {waiting > 0 && (
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-alert" />
          )}
          <Icon
            name="chevronDown"
            size={16}
            className="shrink-0 text-ink-faint transition-colors group-hover/ws:text-ink"
          />
        </>
      }
    />
  );
}

/**
 * You, at the foot of the sidebar: your name and status, and what concerns
 * only you — your profile, your settings, your queued messages, and help.
 * The phone's bottom bar opens the same menu from a button of its own.
 */
export function AccountMenu(props: {
  /** Another button to open it, drawn by its owner; on a phone it opens as a sheet. */
  trigger?: { label: string; className: string; content: ReactNode };
}) {
  const self = useWorkspace((s) => s.self);
  const selfAway = useWorkspace((s) => s.presence[s.self?.id ?? ""] === "away");
  const guest = self?.role === "guest";
  const snoozed = isSnoozed(useWorkspace((s) => s.self?.dndUntil));
  const client = useClient();
  const toast = useToast();
  const actions = useActionContext();
  const items: MenuItem[] = [];
  /** Sets a status straight from the menu: two clicks for the common ones, each ending when it usually does. */
  const setStatus = (statusEmoji: string, statusText: string, statusExpiresAt: number | null) => {
    void client.updateProfile({ statusEmoji, statusText, statusExpiresAt }).then((error) => {
      if (error)
        toast({
          message: failureText("Could not change your status.", error, "Try again."),
          kind: "error",
        });
    });
  };
  if (!guest && self) {
    const ends = self.statusExpiresAt;
    const current =
      `${self.statusEmoji} ${self.statusText}`.trim() + (ends ? ` · ${statusUntil(ends)}` : "");
    if (current)
      items.push({
        id: "clear-status",
        label: "Clear status",
        icon: "close",
        description: current,
        section: "Status",
        ariaLabel: `Clear status, ${current}`,
        onSelect: () => setStatus("", "", null),
      });
    STATUS_PRESETS.slice(0, 3)
      .filter((p) => p.text !== self.statusText)
      .forEach((p, i) => {
        const lasts =
          p.clearAfter === "never"
            ? undefined
            : CLEAR_AFTER.find((c) => c.id === p.clearAfter)!.label;
        items.push({
          id: `status-${p.text}`,
          label: p.text,
          emoji: p.emoji,
          hint: lasts,
          section: !current && i === 0 ? "Set a status" : undefined,
          ariaLabel: `Set status: ${p.text}${lasts ? `, for ${lasts.toLowerCase()}` : ""}`,
          onSelect: () => setStatus(p.emoji, p.text, statusEnd(p.clearAfter)),
        });
      });
  }
  items.push(...menuItems(ACCOUNT_MENU, actions));
  const heading = <AccountHeading guest={guest} snoozed={snoozed} away={selfAway} />;
  if (props.trigger)
    return (
      <Menu
        label="Your account"
        triggerLabel={props.trigger.label}
        items={items}
        heading={heading}
        align="start"
        sheet
        triggerClassName={props.trigger.className}
        triggerContent={props.trigger.content}
      />
    );
  const status = guest
    ? "Guest"
    : self?.statusText || self?.statusEmoji
      ? `${self.statusEmoji} ${self.statusText}`.trim()
      : "Set a status";
  return (
    <div className="min-w-0 flex-1">
      <Menu
        label="Your account"
        triggerLabel={`${self?.displayName ?? "…"}, ${status}, your account`}
        items={items}
        heading={heading}
        width={256}
        align="start"
        triggerClassName="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-ink/[0.05]"
        triggerContent={
          <>
            <AvatarWithPresence
              user={self ?? undefined}
              online={!snoozed && !selfAway}
              away={!snoozed && selfAway}
              size={32}
              ring="var(--color-raised)"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold">
                {self?.displayName ?? "…"}
              </span>
              {/* Between lines a space draws nothing, but keeps the name and the
                  status apart for voice control, which reads the text as written. */}{" "}
              <span className="block truncate text-[12px] text-ink-faint">{status}</span>
            </span>
          </>
        }
      />
    </div>
  );
}

/**
 * Atop the account menu, whose it is: your picture, with whether you are
 * here, your name, and the handle people mention you by.
 */
function AccountHeading(props: { guest: boolean; snoozed: boolean; away: boolean }) {
  const self = useWorkspace((s) => s.self);
  return (
    <div className="flex items-center gap-3">
      <AvatarWithPresence
        user={self ?? undefined}
        online={!props.snoozed && !props.away}
        away={!props.snoozed && props.away}
        size={36}
        ring="var(--color-lifted)"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-semibold text-ink">
          {self?.displayName ?? "…"}
        </div>
        <div className="truncate text-[12px] text-ink-faint">
          {props.guest ? "Guest" : self ? `@${self.handle}` : ""}
        </div>
      </div>
    </div>
  );
}

/** While notifications are paused: until when, and a way to resume now. */
function SnoozedNotice({ until }: { until: number }) {
  const toast = useToast();
  const client = useClient();
  const resumesAt = resumeTime(until, new Date());
  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg bg-ink/[0.05] px-2.5 py-1.5">
      <span className="text-ink-dim">
        <Icon name="bellOff" size={14} />
      </span>
      <span className="min-w-0 flex-1 text-[12px] text-ink-dim">Paused until {resumesAt}</span>
      <button
        onClick={() =>
          void client.preferences.snoozeNotifications(null).then((error) => {
            if (error) toast({ message: failureText("Could not resume notifications.", error) });
          })
        }
        className="rounded px-1 text-[12px] font-medium text-ink hover:underline"
      >
        Resume
      </button>
    </div>
  );
}

/** Do Not Disturb: pause notifications for a while. */
function SnoozeControl() {
  const client = useClient();
  const toast = useToast();
  return (
    <Menu
      label="Pause notifications"
      tooltip="Pause notifications"
      // Headed, so "30 minutes" reads as how long to pause, not a reminder.
      items={snoozeOptions(new Date()).map((o, index) => ({
        id: o.label,
        label: o.label,
        section: index === 0 ? "Pause notifications" : undefined,
        onSelect: () =>
          void client.preferences.snoozeNotificationsUntil(o.until()).then((error) => {
            if (error) toast({ message: failureText("Could not pause notifications.", error) });
          }),
      }))}
      triggerClassName="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-faint transition-colors hover:bg-ink/[0.05] hover:text-ink"
      triggerContent={
        <>
          <Icon name="bell" size={17} />
          <span className="sr-only">Pause notifications</span>
        </>
      }
    />
  );
}

function SectionHeader(props: {
  label: string;
  /** Which section this heads, for focus to find its toggle by. */
  section: string;
  /** Folded away, as Discord's categories fold; a click opens it again. */
  collapsed?: boolean;
  onToggle?: () => void;
  /** Each action shows only its icon, and its label names it. */
  actions: { label: string; icon: IconName; onClick: () => void; badge?: number }[];
  /** A section of this account's own has a menu of what can be done to it (E8). */
  menu?: RowMenu;
}) {
  return (
    <div className="group/section mb-0.5 flex h-7 items-center justify-between pr-0.5">
      <button
        type="button"
        onClick={props.onToggle}
        data-section-toggle={props.section}
        aria-expanded={props.onToggle ? !props.collapsed : undefined}
        className="flex min-w-0 flex-1 items-center gap-0.5 rounded-md py-1 pl-0.5 text-left text-[13px] font-medium text-ink-faint transition-colors hover:text-ink-dim"
      >
        <Icon
          name="chevronDown"
          size={12}
          className={`shrink-0 transition-transform duration-150 ${props.collapsed ? "-rotate-90" : ""}`}
        />
        <span className="truncate">{props.label}</span>
      </button>
      <span className="flex items-center gap-0.5">
        {props.actions.map((a) => (
          <Tooltip key={a.label} label={a.label}>
            <button
              onClick={a.onClick}
              aria-label={a.badge ? `${a.label}, ${a.badge} new` : a.label}
              className="relative flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
            >
              <Icon name={a.icon} size={15} />
              <Badge
                count={a.badge ?? 0}
                dot
                className="absolute -right-0.5 -top-0.5 ring-2 ring-deep"
              />
            </button>
          </Tooltip>
        ))}
        {props.menu && (
          <Menu
            label={`Options for ${props.menu.label}`}
            items={props.menu.items}
            sheet
            tooltip="Section options"
            triggerLabel={`Options for section ${props.menu.label}`}
            triggerContent={<Icon name="dots" size={15} strokeWidth={2} />}
            triggerClassName="icon-live flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.07] hover:text-ink"
          />
        )}
      </span>
    </div>
  );
}

/** One of the small buttons at the end of a channel's row: add people, invite, settings. */
type RowActionKind = "add" | "invite" | "settings";

interface RowAction {
  kind: RowActionKind;
  label: string;
  /** What the row's More menu calls it, where the row's name goes without saying. */
  menuLabel?: string;
  icon: IconName;
}

function rowAction(kind: RowActionKind, name: string): RowAction {
  if (kind === "add")
    return { kind, label: `Add people to ${name}`, menuLabel: "Add people", icon: "userPlus" };
  if (kind === "invite") return { kind, label: "Invite people", icon: "userPlus" };
  return {
    kind,
    label: `Channel settings for ${name}`,
    menuLabel: "Channel settings",
    icon: "settings",
  };
}

/** The menu on a section's header, named for the section. */
interface RowMenu {
  label: string;
  items: MenuItem[];
}

/** What every row calls back, by its conversation's id: the same object for every row and drawing. */
interface RowCalls {
  open: (id: ID) => void;
  action: (id: ID, kind: RowActionKind) => void;
  /** The row's own More menu, made as it opens. */
  menu: (id: ID, label: string) => MenuItem[];
  dragStart: (id: ID, event: React.DragEvent) => void;
  dragEnd: () => void;
}

const ROW_ACTION =
  "flex size-6 items-center justify-center rounded-md text-ink-faint transition-colors hover:bg-ink/[0.08] hover:text-ink";

/**
 * A conversation's row. Its props are plain values and one shared `calls`, so
 * a row is drawn again only when what it shows changes (O21).
 */
const ChannelRow = memo(function ChannelRow(props: {
  id: ID;
  active: boolean;
  unread: boolean;
  muted: boolean;
  draft: boolean;
  /** Who is in this channel’s huddle, by name, a line each; empty for none. */
  huddle: string;
  /** Unread messages here that name this user; 0 for none. */
  mentions: number;
  /** What it is, for the mark before its name. */
  mark: "public" | "private" | "announcement" | "shared" | "direct";
  /** Whom a direct conversation is with, by id and space apart; the workspace a shared channel is shared with. */
  with: string;
  label: string;
  /**
   * Shown at the row's end while it is pointed at, holds the keyboard, or is
   * the one open, as Discord shows its invite and settings (theme.css). Their
   * kinds, space apart.
   */
  actions: string;
  calls: RowCalls;
}) {
  const { id, calls } = props;
  const roomy = props.mark === "direct";
  const huddle = props.huddle ? props.huddle.split("\n") : [];
  const showUnread = props.unread && !props.active && !props.muted;
  // One that comes while the sidebar is open pops in, as the counts do.
  const unreadCame = useChanges(showUnread);
  const [menuOpen, setMenuOpen] = useState(false);
  const actions = props.actions
    ? props.actions.split(" ").map((kind) => rowAction(kind as RowActionKind, props.label))
    : [];
  const count = actions.length + 1;
  // The row's buttons are in its More menu too, so Tab passes the row and its
  // More alone, not every button on every row; a pointer still has them. The
  // items are made only while the menu is open.
  const items: MenuItem[] = menuOpen
    ? [
        ...actions.map((action): MenuItem => ({
          id: `action:${action.label}`,
          label: action.menuLabel ?? action.label,
          icon: action.icon,
          onSelect: () => calls.action(id, action.kind),
        })),
        ...calls
          .menu(id, props.label)
          .map((item, i) =>
            i === 0 && actions.length > 0 && !item.section
              ? { ...item, section: true as const }
              : item,
          ),
      ]
    : [];
  // Holding the row opens its menu, on iOS too, where there is no right-click.
  const hold = useLongPress(() => setMenuOpen(true));
  // A finger's hold is for the menu; iOS would start a drag with it instead.
  const touch = useMediaQuery(TOUCH_QUERY);
  // The open conversation stays in sight, however it was opened: Alt+Down
  // through a long list went past the bottom of the sidebar and on unseen.
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (props.active && row.current) keepInSight(row.current, ".sidebar-scroll");
  }, [props.active]);
  return (
    <li
      ref={row}
      className="channel-item relative"
      data-conversation={id}
      data-active={props.active || undefined}
      // Alt+Shift+Up/Down go to the next of these (conversationKeys.ts).
      data-unread={(props.unread && !props.muted) || props.mentions > 0 || undefined}
      data-actions={count}
      data-menu-open={menuOpen || undefined}
    >
      {/* Discord's unread nub, at the very edge of the sidebar. */}
      {showUnread && (
        <span
          aria-hidden="true"
          className={`fc-fill absolute -left-2 top-1/2 h-2 w-1 -translate-y-1/2 rounded-r-full bg-ink ${
            unreadCame ? "animate-badge-in" : ""
          }`}
        />
      )}
      <button
        onClick={() => calls.open(id)}
        {...hold}
        draggable={touch ? undefined : true}
        onDragStart={touch ? undefined : (event) => calls.dragStart(id, event)}
        onDragEnd={touch ? undefined : calls.dragEnd}
        onContextMenu={(event) => {
          event.preventDefault();
          setMenuOpen(true);
        }}
        aria-current={props.active ? "page" : undefined}
        className={`channel-row flex h-[34px] w-full items-center gap-2 rounded-lg px-2 text-left text-[15px] font-medium transition-colors ${
          props.active
            ? "channel-row-active text-ink"
            : props.muted
              ? "text-ink-faint hover:bg-ink/[0.06]"
              : props.unread
                ? "font-semibold text-ink hover:bg-ink/[0.06]"
                : "text-ink-faint hover:bg-ink/[0.06] hover:text-ink-dim"
        }`}
      >
        <span
          className={`flex shrink-0 items-center justify-center ${
            roomy ? "w-5" : "w-4"
          } ${props.active ? "text-copper" : showUnread ? "text-ink-dim" : "text-ink-faint"}`}
        >
          {roomy ? <DmMark with={props.with} /> : <RoomMark mark={props.mark} with={props.with} />}
        </span>{" "}
        <span className="min-w-0 flex-1 truncate">{props.label}</span>
        {huddle.length > 0 && (
          <span
            role="img"
            aria-label={`Huddle with ${namesList(huddle)}`}
            title={`Huddle with ${namesList(huddle)}`}
            className="flex shrink-0 items-center gap-0.5 text-online"
          >
            <Icon name="headphones" size={14} />
            <span className="tabular text-[11px] font-semibold">{huddle.length}</span>
          </span>
        )}
        {props.draft && !props.active && (
          <span role="img" aria-label="Draft" title="Draft" className="shrink-0 text-ink-faint">
            <Icon name="edit" size={13} />
          </span>
        )}
        {props.muted && (
          <span role="img" aria-label="Muted" title="Muted" className="shrink-0 text-ink-faint">
            <Icon name="bellOff" size={13} />
          </span>
        )}
        <Badge
          count={props.mentions}
          label={`${props.mentions} unread ${
            props.mentions === 1 ? "mention" : "mentions"
          } in ${props.label}`}
        />
      </button>
      {/* Beside the row's button, not in it: a button may not hold another. */}
      <span className="channel-actions absolute right-1 top-1/2 -translate-y-1/2 items-center gap-0.5">
        {actions.map((action) => (
          <Tooltip key={action.kind} label={action.label}>
            <button
              type="button"
              aria-label={action.label}
              onClick={() => calls.action(id, action.kind)}
              tabIndex={-1}
              className={ROW_ACTION}
            >
              <Icon name={action.icon} size={15} />
            </button>
          </Tooltip>
        ))}
        <Menu
          label={`Options for ${props.label}`}
          items={items}
          sheet
          open={menuOpen}
          onOpenChange={setMenuOpen}
          tooltip="More"
          triggerLabel={`More options for ${props.label}`}
          triggerContent={<Icon name="dots" size={15} strokeWidth={2} />}
          triggerClassName={`icon-live ${ROW_ACTION}`}
        />
      </span>
    </li>
  );
});

/** A channel's mark before its name: #, a lock, a megaphone, or a link for one shared. */
function RoomMark(props: { mark: string; with: string }) {
  if (props.mark === "shared")
    return (
      <span role="img" aria-label={`Shared with ${props.with}`} title={`Shared with ${props.with}`}>
        <Icon name="link" size={14} />
      </span>
    );
  if (props.mark === "announcement")
    return (
      <span role="img" aria-label="Announcement channel" title="Announcement channel">
        <Icon name="megaphone" size={14} />
      </span>
    );
  if (props.mark === "private")
    return (
      <span role="img" aria-label="Private channel" title="Private channel">
        <Icon name="lock" size={14} />
      </span>
    );
  // Drawn, and still read as "# general" as it was typed.
  return (
    <>
      <Icon name="hash" size={15} />
      <span className="sr-only">#</span>
    </>
  );
}

/**
 * The face of whom a direct conversation is with, and whether anyone in it is
 * here. It alone reads presence, so someone coming and going redraws their
 * conversations' marks, not the sidebar.
 */
function DmMark(props: { with: string }) {
  const others = props.with ? props.with.split(" ") : [];
  const first = useWorkspace((s) => s.users[others[0] ?? ""]);
  const here = useWorkspace((s) =>
    others.some((id) => s.presence[id] === "online")
      ? "online"
      : others.some((id) => s.presence[id] === "away")
        ? "away"
        : "",
  );
  const online = here === "online";
  const away = here === "away";
  return first ? (
    <AvatarWithPresence
      user={first}
      online={online}
      away={away}
      size={20}
      ring="var(--color-deep)"
    />
  ) : (
    <PresenceDot online={online} away={away} />
  );
}
