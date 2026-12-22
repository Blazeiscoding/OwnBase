import {
  endpoints,
  DEFAULT_CHANNEL_PREFS,
  type ChannelPrefs,
  type ID,
  type NotifyLevel,
  type NotifySchedule,
  type SidebarSection,
  type ReadySnapshot,
} from "@ownbase/protocol";
import type { StoreApi } from "zustand/vanilla";
import { answerOf, doneOf, notConnected } from "./answers.js";
import type { Api, ApiError } from "./api.js";
import { unlessWriting, type OptimisticWrites, type WriteSpec } from "./optimisticWrites.js";
import type { WorkspaceState } from "./workspaceState.js";
import type { EphemeralHandlers } from "./eventHandlers.js";

function omitKeys<T extends object>(values: T, keys: string[]): Partial<T> {
  const out: Partial<T> = { ...values };
  for (const key of keys) delete out[key as keyof T];
  return out;
}

/**
 * This account's own choices about its workspace: its sidebar sections and
 * what notifies it, shown at once and saved after (see `OptimisticWrites`).
 */
export class Preferences {
  constructor(
    private readonly api: Api,
    private readonly store: StoreApi<WorkspaceState>,
    private readonly writes: OptimisticWrites,
    private readonly isStopped: () => boolean,
  ) {}

  /** The account's notification choices and sidebar sections, as a connection's snapshot gives them. */
  fromSnapshot(snap: ReadySnapshot): Partial<WorkspaceState> {
    return {
      sidebarSections: snap.sidebarSections,
      notifyDefault: snap.notifyDefault,
      notifySchedule: snap.notifySchedule,
      notifyEmail: snap.notifyEmail,
    };
  }

  /**
   * What this or another device of the account saved. A choice still being
   * saved from here stays on top until its own answer comes back.
   */
  readonly ephemeral: EphemeralHandlers<
    "prefs" | "notify.default" | "notify.schedule" | "notify.email" | "sidebar.sections"
  > = {
    prefs: (event, s) =>
      unlessWriting(this.writes, { kind: "prefs", channelId: event.channelId }, event.prefs, {
        prefs: { ...s.prefs, [event.channelId]: event.prefs },
      }),
    "notify.default": (event) =>
      unlessWriting(this.writes, { kind: "notifyDefault" }, event.level, {
        notifyDefault: event.level,
      }),
    "notify.schedule": (event) =>
      unlessWriting(this.writes, { kind: "notifySchedule" }, event.schedule, {
        notifySchedule: event.schedule,
      }),
    "notify.email": (event) =>
      unlessWriting(this.writes, { kind: "notifyEmail" }, event.on, { notifyEmail: event.on }),
    // A reorder of this device's still on its way is not undone by an older word.
    "sidebar.sections": (event) =>
      unlessWriting(this.writes, { kind: "sectionOrder" }, event.sections, {
        sidebarSections: event.sections,
      }),
  };

  private get state(): WorkspaceState {
    return this.store.getState();
  }

  private get stopped(): boolean {
    return this.isStopped();
  }

  /**
   * Adds a section to this account's sidebar, last, and gives it once the
   * server has it; the refusal instead, such as at the limit (E8).
   */
  createSidebarSection(name: string): Promise<SidebarSection | ApiError> {
    return answerOf(async () => {
      const { section, sections } = await this.api.call(endpoints.createSidebarSection, {
        body: { name },
      });
      this.keepSections(sections);
      return section;
    });
  }

  renameSidebarSection(id: ID, name: string): Promise<ApiError | null> {
    return doneOf(async () =>
      this.keepSections(
        (await this.api.call(endpoints.renameSidebarSection, { params: { id }, body: { name } }))
          .sections,
      ),
    );
  }

  /** Deletes one of this account's sections; its conversations go back where they would be. */
  deleteSidebarSection(id: ID): Promise<ApiError | null> {
    return doneOf(async () =>
      this.keepSections(
        (await this.api.call(endpoints.deleteSidebarSection, { params: { id } })).sections,
      ),
    );
  }

  /**
   * Puts this account's sections in a new order, shown at once. A refusal,
   * such as a section added on another device meanwhile, shows the list the
   * server last told this one.
   */
  orderSidebarSections(ids: ID[]): Promise<ApiError | null> {
    return this.writes.write<SidebarSection[], ID[]>({ kind: "sectionOrder" }, ids, {
      read: () => this.state.sidebarSections,
      show: (sidebarSections) => this.store.setState({ sidebarSections }),
      send: async (order) =>
        (await this.api.call(endpoints.orderSidebarSections, { body: { ids: order } })).sections,
      apply: (sections, order) => {
        const byId = new Map(sections.map((section) => [section.id, section]));
        return order.flatMap((id) => byId.get(id) ?? []);
      },
    });
  }

  private keepSections(sections: SidebarSection[]): void {
    if (this.stopped) return;
    if (!this.writes.heard({ kind: "sectionOrder" }, sections))
      this.store.setState({ sidebarSections: sections });
  }

  /**
   * Shows a notification choice for one channel at once, then saves it. If
   * the server refuses, the channel shows what the server has, and the
   * choice is kept in `prefsWrites` to try again, unless a later choice has
   * already replaced it: an earlier request failing never undoes a later one.
   */
  setChannelPrefs(channelId: ID, patch: Partial<ChannelPrefs>): Promise<ApiError | null> {
    // A level chosen here is this conversation's own from now on, as the
    // server will say; shown so at once.
    if (patch.notifyLevel !== undefined && patch.notifyChosen === undefined)
      patch = { ...patch, notifyChosen: true };
    return this.writes.write({ kind: "prefs", channelId }, patch, this.prefsSpec(channelId));
  }

  /** Tries again to save the notification choice for a channel that failed. */
  retryChannelPrefs(channelId: ID): void {
    void this.writes.retry({ kind: "prefs", channelId });
  }

  private prefsSpec(channelId: ID): WriteSpec<ChannelPrefs, Partial<ChannelPrefs>> {
    return {
      read: () => this.state.prefs[channelId] ?? DEFAULT_CHANNEL_PREFS,
      show: (prefs, { saving, failed }) =>
        this.store.setState((s) => {
          const prefsWrites = { ...s.prefsWrites };
          const unsaved = failed && Object.keys(failed).length > 0 ? failed : null;
          if (saving || unsaved) prefsWrites[channelId] = { saving, failed: unsaved };
          else delete prefsWrites[channelId];
          return { prefs: { ...s.prefs, [channelId]: prefs }, prefsWrites };
        }),
      send: async (change) =>
        (
          await this.api.call(endpoints.setChannelPrefs, {
            params: { id: channelId },
            body: change,
          })
        ).prefs,
      merge: (earlier, later) => ({ ...earlier, ...later }),
      apply: (prefs, change) => ({ ...prefs, ...change }),
      unreplaced: (change, replacement) => {
        const rest = omitKeys(change, Object.keys(replacement));
        return Object.keys(rest).length > 0 ? rest : null;
      },
      keepFailed: true,
      same: (a, b) =>
        Object.keys({ ...a, ...b }).every(
          (key) => a[key as keyof ChannelPrefs] === b[key as keyof ChannelPrefs],
        ),
    };
  }

  /** Snooze notifications for `minutes`, or pass null to clear Do Not Disturb. */
  snoozeNotifications(minutes: number | null): Promise<ApiError | null> {
    return this.snoozeNotificationsUntil(minutes === null ? null : Date.now() + minutes * 60_000);
  }

  /**
   * Pause notifications until an epoch ms time; null resumes them now. The
   * server ends with the latest snooze chosen here, whatever order the
   * requests reach it in; if that one is refused, only the snooze goes back,
   * to what the server last said, and the rest of the profile is left as it
   * now is.
   */
  snoozeNotificationsUntil(dndUntil: number | null): Promise<ApiError | null> {
    if (!this.state.self) return Promise.resolve(notConnected());
    return this.writes.write({ kind: "dnd" }, dndUntil, {
      read: () => this.state.self?.dndUntil ?? null,
      show: (until) =>
        this.store.setState((s) => {
          if (!s.self || s.self.dndUntil === until) return {};
          const self = { ...s.self, dndUntil: until };
          return { self, users: { ...s.users, [self.id]: self } };
        }),
      send: async (until) =>
        (await this.api.call(endpoints.updateMe, { body: { dndUntil: until } })).user.dndUntil,
    });
  }

  /**
   * What conversations notify about unless one was set on its own (v53),
   * shown at once; put back when the server refused, resolving with why.
   */
  setNotifyDefault(level: NotifyLevel): Promise<ApiError | null> {
    if (!this.state.self) return Promise.resolve(notConnected());
    return this.writes.write<NotifyLevel>({ kind: "notifyDefault" }, level, {
      read: () => this.state.notifyDefault,
      show: (notifyDefault) => this.store.setState({ notifyDefault }),
      send: async (chosen) =>
        (await this.api.call(endpoints.setNotifyDefault, { body: { level: chosen } })).level,
    });
  }

  /** Whether this account is mailed about direct messages and mentions it missed. */
  setNotifyEmail(on: boolean): Promise<ApiError | null> {
    if (!this.state.self) return Promise.resolve(notConnected());
    return this.writes.write<boolean>({ kind: "notifyEmail" }, on, {
      read: () => this.state.notifyEmail,
      show: (notifyEmail) => this.store.setState({ notifyEmail }),
      send: async (chosen) =>
        (await this.api.call(endpoints.setNotifyEmail, { body: { on: chosen } })).on,
    });
  }

  /**
   * The hours this account allows notifications (K12), or null for always,
   * shown at once; put back when the server refused, resolving with why.
   */
  setNotifySchedule(schedule: NotifySchedule | null): Promise<ApiError | null> {
    if (!this.state.self) return Promise.resolve(notConnected());
    // Boxed, because the writes take a null change for none at all.
    type Change = { schedule: NotifySchedule | null };
    return this.writes.write<NotifySchedule | null, Change>(
      { kind: "notifySchedule" },
      { schedule },
      {
        read: () => this.state.notifySchedule,
        show: (notifySchedule) => this.store.setState({ notifySchedule }),
        send: async (chosen) =>
          (
            await this.api.call(endpoints.setNotifySchedule, {
              body: { schedule: chosen.schedule },
            })
          ).schedule,
        apply: (_, change) => change.schedule,
        same: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      },
    );
  }
}
