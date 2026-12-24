import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { channelPermissions, isDirect, type Channel, type ID } from "@ownbase/protocol";
import { useWorkspace } from "../context.js";
import { action, offered, runAction, type ActionContext } from "../lib/actions.js";
import { channelTitle } from "../lib/format.js";
import { huddleNames } from "../lib/huddleView.js";
import { useNavigation, useNavigationState } from "../lib/navigation.js";
import {
  setUnreadOnly,
  shownRow,
  toggleCollapsed,
  useCollapsed,
  useUnreadOnly,
} from "../lib/sidebarLayout.js";
import { ChannelRow, type RowActionKind, type RowCalls } from "./ChannelRow.js";
import { Icon } from "./Icon.js";
import { SectionHeader } from "./SectionHeader.js";
import { SectionNaming, useSectionMenu, type NamingSection } from "./SidebarSections.js";
import { useConversationDrag } from "./useConversationDrag.js";
import { useRowMenu } from "./useRowMenu.js";
import type { SidebarConversations } from "./useSidebarConversations.js";

/** The part of the sidebar that scrolls: every conversation, in its section. */
export function ConversationList(props: {
  conversations: SidebarConversations;
  actions: ActionContext;
  /** Scrolls with the conversations, above them. */
  children: ReactNode;
}) {
  const { actions, conversations } = props;
  const { starred, sectioned, rooms, dms } = conversations;
  const nav = useNavigation();
  const activeChannelId = useNavigationState((s) => s.channelId);
  const friendRequests = useWorkspace(
    (s) => s.friends.filter((f) => f.status === "incoming").length,
  );
  const users = useWorkspace((s) => s.users);
  const self = useWorkspace((s) => s.self);
  const prefs = useWorkspace((s) => s.prefs);
  const sections = useWorkspace((s) => s.sidebarSections);
  const huddles = useWorkspace((s) => s.huddles);
  const mentionCounts = useWorkspace((s) => s.mentionCounts);

  const unread = (id: ID) => conversations.unread.has(id);
  // Muted channels still show unread state, just quietly.
  const isMuted = (id: ID) => prefs[id]?.muted ?? false;
  const huddleWith = (id: ID) => huddleNames(huddles[id] ?? [], users, self?.id);
  const mentions = (id: ID) => mentionCounts[id] ?? 0;
  /** As rowWaits: unread and not muted, or naming this account. */
  const waits = (id: ID) => (unread(id) && !isMuted(id)) || mentions(id) > 0;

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

  const { list, follow } = useFollowMovedRow();
  const [naming, setNaming] = useState<NamingSection | null>(null);
  const { dropOn, dropZone, dragStart, dragEnd } = useConversationDrag(follow);
  const sectionMenu = useSectionMenu((section) => setNaming({ mode: "rename", section }));
  const rowMenu = useRowMenu({
    newSection: (moveId) => setNaming({ mode: "create", moveId }),
    moved: follow,
  });

  const invite = action("invite");
  /**
   * Discord's two actions at the end of a channel's row: invite and settings,
   * before the row's More menu, named here so a row's props stay plain words.
   * Everyone in a public channel is everyone in the workspace, so inviting to
   * one invites to the workspace; a private one is joined by being added.
   */
  function channelActions(ch: Channel): string {
    const kinds: RowActionKind[] = [];
    if (ch.type === "private") {
      if (channelPermissions(self ?? undefined, ch, conversations.members.has(ch.id)).invite)
        kinds.push("add");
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
  // this drawing's state through a ref.
  const latest = useRef({ rowMenu, runRowAction });
  latest.current = { rowMenu, runRowAction };
  const rowCalls = useMemo<RowCalls>(
    () => ({
      open: (id) => nav.navigate({ to: "conversation", channelId: id }),
      action: (id, kind) => latest.current.runRowAction(id, kind),
      menu: (id, label) => latest.current.rowMenu(id, label),
      dragStart,
      dragEnd,
    }),
    [nav, dragStart, dragEnd],
  );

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
        draft={conversations.drafts.has(ch.id)}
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
    <div ref={list} className="sidebar-scroll flex-1 overflow-y-auto px-2 pb-3 pt-1.5">
      {props.children}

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
              menu={sectionMenu(section, index, inIt.length)}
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
      {naming && <SectionNaming naming={naming} onClose={() => setNaming(null)} onMoved={follow} />}
    </div>
  );
}

/**
 * A row starred or unstarred from its own menu moves to another section, and
 * the menu's button goes with it. Focus follows it there, or to the header
 * of a folded section it went into, rather than falling out of the sidebar.
 */
function useFollowMovedRow() {
  const list = useRef<HTMLDivElement>(null);
  const moved = useRef<{ id: ID; section: string } | null>(null);
  useEffect(() => {
    const to = moved.current;
    if (!to) return;
    moved.current = null;
    const row = list.current?.querySelector<HTMLElement>(`[data-conversation="${to.id}"]`);
    if (row) {
      // A row's buttons are hidden until it holds focus (theme.css), and a
      // hidden button cannot take it, so the row's own button takes it first.
      row.querySelector<HTMLElement>(".channel-row")?.focus();
      row.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
    } else {
      list.current?.querySelector<HTMLElement>(`[data-section-toggle="${to.section}"]`)?.focus();
    }
  });
  return {
    list,
    /** Says a row is about to move, so focus goes with it once it has. */
    follow: (id: ID, section: string) => {
      moved.current = { id, section };
    },
  };
}
