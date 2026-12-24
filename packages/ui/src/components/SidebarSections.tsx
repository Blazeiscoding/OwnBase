import { lazy, Suspense } from "react";
import { isDirect, SIDEBAR_SECTIONS_MAX, type ID, type SidebarSection } from "@ownbase/protocol";
import { ApiError } from "@ownbase/client-core";
import { useClient, useWorkspace } from "../context.js";
import { moveConversation } from "../lib/conversationChoices.js";
import { failureText } from "../lib/failure.js";
import { useConfirm } from "./Confirm.js";
import type { MenuItem } from "./Menu.js";
import type { SectionMenu } from "./SectionHeader.js";
import { useToast } from "./Toast.js";

// Naming a section is now and then, so its window loads on first use (E8).
const SectionNameDialog = lazy(() =>
  import("./SectionNameDialog.js").then((module) => ({ default: module.SectionNameDialog })),
);

/** A section being named: a new one, which the conversation `moveId` goes into, or one renamed. */
export type NamingSection =
  | { mode: "create"; moveId: ID }
  | { mode: "rename"; section: SidebarSection };

/** The window that names one of this account's sections (E8), and what saving the name does. */
export function SectionNaming(props: {
  naming: NamingSection;
  onClose: () => void;
  /** A new section is made and the conversation is about to go into it. */
  onMoved: (id: ID, place: string) => void;
}) {
  const { naming } = props;
  const client = useClient();
  const toast = useToast();
  const channels = useWorkspace((s) => s.channels);
  const sections = useWorkspace((s) => s.sidebarSections);
  return (
    <Suspense fallback={null}>
      <SectionNameDialog
        title={naming.mode === "create" ? "New section" : "Rename section"}
        submitLabel={naming.mode === "create" ? "Create section" : "Rename"}
        initial={naming.mode === "rename" ? naming.section.name : ""}
        onClose={props.onClose}
        onSubmit={async (name) => {
          if (naming.mode === "rename") {
            const error = await client.preferences.renameSidebarSection(naming.section.id, name);
            return error && failureText("Could not rename the section.", error);
          }
          const made = await client.preferences.createSidebarSection(name);
          if (made instanceof ApiError)
            return sections.length >= SIDEBAR_SECTIONS_MAX
              ? `A sidebar keeps at most ${SIDEBAR_SECTIONS_MAX} sections. Delete one to make another.`
              : failureText("Could not create the section.", made);
          const moveId = naming.moveId;
          if (channels[moveId]) {
            props.onMoved(moveId, `section:${made.id}`);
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
  );
}

/** Makes a section's own menu: rename it, move it up or down, delete it. */
export function useSectionMenu(onRename: (section: SidebarSection) => void) {
  const client = useClient();
  const toast = useToast();
  const confirm = useConfirm();
  const list = useWorkspace((s) => s.sidebarSections);

  /** `count`: how many conversations the sidebar shows as the section's. */
  return (section: SidebarSection, index: number, count: number): SectionMenu => {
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
        onSelect: () => onRename(section),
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
  };
}
