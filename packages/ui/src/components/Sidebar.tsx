import { lazy, Suspense, type ReactNode } from "react";
import { useWorkspace } from "../context.js";
import { runAction, useActionContext } from "../lib/actions.js";
import { useNavigation } from "../lib/navigation.js";
import { shortcutLabel } from "../lib/shortcuts.js";
import { setUnreadOnly, useUnreadOnly } from "../lib/sidebarLayout.js";
import { useWorkspaceShell } from "../lib/workspaceShell.js";
import { ConversationList } from "./ConversationList.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { HostingStatus } from "./HostingStatus.js";
import { Icon } from "./Icon.js";
import { SidebarConnection } from "./SidebarConnection.js";
import { SidebarFoot } from "./SidebarFoot.js";
import { SidebarPlaces } from "./SidebarPlaces.js";
import { Tooltip } from "./Tooltip.js";
import { useSidebarConversations } from "./useSidebarConversations.js";
import { WorkspaceMenu } from "./WorkspaceMenu.js";
import { WorkspaceRail } from "./WorkspaceRail.js";

// Guests alone are offered an account of their own.
const KeepAccountOffer = lazy(() =>
  import("./KeepAccountOffer.js").then((module) => ({ default: module.KeepAccountOffer })),
);

export function Sidebar(props: {
  /** Shown under the Jump button, such as the owner's first steps. */
  gettingStarted?: ReactNode;
}) {
  const nav = useNavigation();
  const shell = useWorkspaceShell();
  const actions = useActionContext();
  const workspaceName = useWorkspace((s) => s.workspaceName);
  const guest = useWorkspace((s) => s.self?.role === "guest");
  // Read here and not in the list, so a message or a read draws the foot again
  // too: it looks at the clock only as it draws, and so drops a pause that ended.
  const conversations = useSidebarConversations();
  const mentionCounts = useWorkspace((s) => s.mentionCounts);
  const totalMentions = Object.values(mentionCounts).reduce((sum, n) => sum + n, 0);
  const unreadOnly = useUnreadOnly();
  const others = shell.otherWorkspaces;
  const name = workspaceName || "Connecting…";

  return (
    <nav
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
          <SidebarConnection />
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

          <ConversationList conversations={conversations} actions={actions}>
            {props.gettingStarted}
            <SidebarPlaces actions={actions} mentions={totalMentions} />
          </ConversationList>
        </div>
      </div>
      {guest && (
        <ErrorBoundary fallback={null}>
          <Suspense fallback={null}>
            <KeepAccountOffer onKeep={() => runAction(actions, "create-account")} />
          </Suspense>
        </ErrorBoundary>
      )}
      <SidebarFoot actions={actions} />
    </nav>
  );
}
