import { endpoints } from "@ownbase/protocol";
import type {
  AccessPolicy,
  CreateUserGroupBody,
  CustomEmoji,
  ID,
  UpdateUserGroupBody,
  UserGroup,
  WorkspacePermissions,
  ReadySnapshot,
} from "@ownbase/protocol";
import type { StoreApi } from "zustand/vanilla";
import { answerOf, doneOf } from "./answers.js";
import type { Api, ApiError } from "./api.js";
import type { WorkspaceState } from "./workspaceState.js";
import type { EphemeralHandlers } from "./eventHandlers.js";

/**
 * What the workspace keeps for everyone in it: its name, who may join, link
 * previews, its icon, custom emoji and user groups. Each change shows here as
 * soon as the server keeps it, rather than when its event arrives.
 */
export class WorkspaceSettings {
  constructor(
    private readonly api: Api,
    private readonly store: StoreApi<WorkspaceState>,
    private readonly isStopped: () => boolean,
  ) {}

  /** The workspace's settings as a connection's snapshot gives them. */
  fromSnapshot(snap: ReadySnapshot): Partial<WorkspaceState> {
    return {
      workspaceName: snap.workspaceName,
      accessPolicy: snap.accessPolicy,
      linkPreviews: snap.linkPreviews,
      ai: snap.ai,
      iconVersion: snap.iconVersion,
      customEmoji: Object.fromEntries(snap.customEmoji.map((emoji) => [emoji.name, emoji])),
      emojiAddingAdminsOnly: snap.emojiAddingAdminsOnly,
      workspacePermissions: snap.workspacePermissions,
      userGroups: Object.fromEntries(snap.userGroups.map((group) => [group.id, group])),
    };
  }

  /** What the server tells everyone when the workspace's settings change. */
  readonly ephemeral: EphemeralHandlers<
    | "workspace.renamed"
    | "workspace.accessPolicy"
    | "workspace.linkPreviews"
    | "workspace.ai"
    | "workspace.icon"
    | "emoji.added"
    | "emoji.removed"
    | "workspace.emojiAdding"
    | "workspace.permissions"
    | "userGroup.saved"
    | "userGroup.deleted"
  > = {
    "workspace.renamed": (event) => ({
      workspaceName: event.workspaceName,
      workspaceRenamedBy: event.by,
    }),
    "workspace.accessPolicy": (event) => ({ accessPolicy: event.accessPolicy }),
    "workspace.linkPreviews": (event) => ({ linkPreviews: event.enabled }),
    "workspace.ai": (event) => ({ ai: event.ai }),
    "workspace.icon": (event) => ({ iconVersion: event.iconVersion }),
    "emoji.added": (event) => this.keepEmoji(event.emoji),
    "emoji.removed": (event) => this.forgetEmoji(event.id, event.name),
    "workspace.emojiAdding": (event) => ({ emojiAddingAdminsOnly: event.adminsOnly }),
    "workspace.permissions": (event) => ({ workspacePermissions: event.permissions }),
    "userGroup.saved": (event) => this.keepGroup(event.group),
    "userGroup.deleted": (event) => this.forgetGroup(event.id),
  };

  private get state(): WorkspaceState {
    return this.store.getState();
  }

  private get stopped(): boolean {
    return this.isStopped();
  }

  /**
   * Renames the workspace, for its owner and admins, and shows the name the
   * server kept as soon as it answers, rather than when its event arrives.
   */
  renameWorkspace(name: string): Promise<string | ApiError> {
    return answerOf(async () => {
      const { workspaceName } = await this.api.call(endpoints.renameWorkspace, { body: { name } });
      if (!this.stopped) this.store.setState({ workspaceName });
      return workspaceName;
    });
  }

  /**
   * Changes who may join, for its owner and admins, and shows what the server
   * kept as soon as it answers. Leaving guests allowed signs every guest out.
   */
  setAccessPolicy(policy: AccessPolicy): Promise<ApiError | null> {
    return doneOf(async () => {
      const { accessPolicy } = await this.api.call(endpoints.setAccessPolicy, {
        body: { accessPolicy: policy },
      });
      if (!this.stopped) this.store.setState({ accessPolicy });
    });
  }

  /** Turns link previews on or off, for its owner and admins, and shows the answer at once. */
  setLinkPreviews(enabled: boolean): Promise<ApiError | null> {
    return doneOf(async () => {
      const answer = await this.api.call(endpoints.setLinkPreviews, { body: { enabled } });
      if (!this.stopped) this.store.setState({ linkPreviews: answer.enabled });
    });
  }

  /**
   * Sets the workspace's icon, for its owner and admins, and shows the new
   * one as soon as the server keeps it, rather than when its event arrives.
   */
  setWorkspaceIcon(image: Blob): Promise<ApiError | null> {
    return doneOf(async () => {
      const { iconVersion } = await this.api.call(endpoints.setWorkspaceIcon, { body: image });
      if (!this.stopped) this.store.setState({ iconVersion });
    });
  }

  /**
   * Adds a custom emoji under `name` (J12): a PNG, GIF or WebP picture,
   * shown here as soon as the server keeps it. Gives the emoji, or the
   * refusal, such as a name already taken.
   */
  addCustomEmoji(name: string, image: Blob): Promise<CustomEmoji | ApiError> {
    return answerOf(async () => {
      const { emoji } = await this.api.call(endpoints.addCustomEmoji, {
        query: { name },
        body: image,
      });
      this.keepEmoji(emoji);
      return emoji;
    });
  }

  /** Removes a custom emoji, for whoever added it and for admins, at once here too. */
  removeCustomEmoji(emoji: CustomEmoji): Promise<ApiError | null> {
    return doneOf(async () => {
      await this.api.call(endpoints.removeCustomEmoji, { params: { id: emoji.id } });
      this.forgetEmoji(emoji.id, emoji.name);
    });
  }

  /** Keeps adding custom emoji to the owner and admins, or opens it to every member. */
  setEmojiAdding(adminsOnly: boolean): Promise<ApiError | null> {
    return doneOf(async () => {
      const answer = await this.api.call(endpoints.setEmojiAdding, { body: { adminsOnly } });
      if (!this.stopped) this.store.setState({ emojiAddingAdminsOnly: answer.adminsOnly });
    });
  }

  /** Keeps what is named to the owner and admins, or opens it to everyone (K23). */
  setWorkspacePermissions(patch: Partial<WorkspacePermissions>): Promise<ApiError | null> {
    return doneOf(async () => {
      const answer = await this.api.call(endpoints.setWorkspacePermissions, { body: patch });
      if (!this.stopped) this.store.setState({ workspacePermissions: answer.permissions });
    });
  }

  keepEmoji(emoji: CustomEmoji): void {
    if (this.stopped) return;
    const known = this.state.customEmoji;
    if (known[emoji.name]?.id === emoji.id) return;
    this.store.setState({ customEmoji: { ...known, [emoji.name]: emoji } });
  }

  /** Forgets one, unless the name already belongs to a newer emoji. */
  forgetEmoji(id: ID, name: string): void {
    if (this.stopped) return;
    const known = this.state.customEmoji;
    if (known[name]?.id !== id) return;
    const { [name]: _gone, ...rest } = known;
    this.store.setState({ customEmoji: rest });
  }

  /**
   * Makes a user group (J13), for admins: a handle no person or group has, a
   * name and its people. Gives the group, or the refusal.
   */
  createUserGroup(body: CreateUserGroupBody): Promise<UserGroup | ApiError> {
    return answerOf(async () => {
      const { group } = await this.api.call(endpoints.createUserGroup, { body });
      this.keepGroup(group);
      return group;
    });
  }

  /** Renames a user group, or replaces who is in it, at once here too. */
  updateUserGroup(id: ID, body: UpdateUserGroupBody): Promise<UserGroup | ApiError> {
    return answerOf(async () => {
      const { group } = await this.api.call(endpoints.updateUserGroup, { params: { id }, body });
      this.keepGroup(group);
      return group;
    });
  }

  deleteUserGroup(id: ID): Promise<ApiError | null> {
    return doneOf(async () => {
      await this.api.call(endpoints.deleteUserGroup, { params: { id } });
      this.forgetGroup(id);
    });
  }

  keepGroup(group: UserGroup): void {
    if (this.stopped) return;
    this.store.setState({ userGroups: { ...this.state.userGroups, [group.id]: group } });
  }

  forgetGroup(id: ID): void {
    if (this.stopped || !(id in this.state.userGroups)) return;
    const { [id]: _gone, ...rest } = this.state.userGroups;
    this.store.setState({ userGroups: rest });
  }

  /** Removes the workspace's icon, for its owner and admins, at once here too. */
  removeWorkspaceIcon(): Promise<ApiError | null> {
    return doneOf(async () => {
      await this.api.call(endpoints.removeWorkspaceIcon);
      if (!this.stopped) this.store.setState({ iconVersion: null });
    });
  }
}
