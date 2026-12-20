import {
  DEFAULT_WORKSPACE_NAME,
  DEFAULT_MESSAGE_RULES,
  DEFAULT_WORKSPACE_PERMISSIONS,
  GIF_LOADING,
  GIF_RATINGS,
  GIF_SEARCHES,
  isAccessPolicy,
  isGifProvider,
  EXPERIMENTAL_FEATURES,
  NO_EXPERIMENTS,
  WORKSPACE_PERMISSIONS,
  type AccessPolicy,
  type ExperimentalSettings,
  type GifLoading,
  type GifProvider,
  type GifRating,
  type GifSearches,
  type ID,
  type MessageRules,
  type PermissionHolders,
  type WorkspacePermission,
  type WorkspacePermissions,
  type WelcomeMessage,
} from "@ownbase/protocol";
import type { ExtensionStorage } from "../extensions.js";
import { secretToken, ulid } from "../ids.js";
import {
  ICON_META_KEYS,
  readStoredIcon,
  storedIconRows,
  type WorkspaceIcon,
} from "./workspaceIcon.js";
import { WORKSPACE_NAME_ROW } from "./workspaceFile.js";
import { AI_SETTING, type StoredAi } from "../ai/store.js";

/** The rows of the database's `meta` table, which hold every workspace setting. */
export interface MetaRows {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  deleteMeta(key: string): void;
  listMeta(prefix: string): { key: string; value: string }[];
}

type Row = [key: string, value: string | null];

/** One workspace setting: the rows it is kept in, and what they mean. */
export interface Setting<T> {
  /** The setting as its rows hold it, or null when they hold none that is valid. */
  read(row: (key: string) => string | null): T | null;
  /** The rows that hold `value`; a null value removes its row. */
  write(value: T): Row[];
  /** What it is while none is stored. Absent, the first read makes one and keeps it. */
  fallback: T | (() => T);
  /** Made and kept on first read, rather than read as the fallback each time. */
  kept?: true;
}

/** The `meta` row that holds each workspace permission. */
export const PERMISSION_ROWS: Record<WorkspacePermission, string> = {
  createPublicChannels: "permission_create_public",
  createPrivateChannels: "permission_create_private",
  notifyChannel: "permission_notify_channel",
  invitePeople: "permission_invite",
};

const GROUPS_ROW_PREFIX = "groups:";

function readHolders(value: string | null): PermissionHolders {
  if (value === "admins") return "admins";
  if (value?.startsWith(GROUPS_ROW_PREFIX))
    return { groups: value.slice(GROUPS_ROW_PREFIX.length).split(",").filter(Boolean) };
  return "everyone";
}

function writeHolders(holders: PermissionHolders): string {
  return typeof holders === "string" ? holders : GROUPS_ROW_PREFIX + holders.groups.join(",");
}

/**
 * GIF search as kept (K21): the provider in use, or null while GIFs are off,
 * and a key for each provider given one, so changing back needs none typed again.
 */
export interface StoredGifs {
  provider: GifProvider | null;
  keys: Partial<Record<GifProvider, string>>;
  address: string | null;
  rating: GifRating;
  loading: GifLoading;
  /**
   * Where GIPHY and KLIPY are searched (K21b): each device, as their terms
   * ask, until an owner or admin chooses this server.
   */
  searches: GifSearches;
}

const NO_GIFS: StoredGifs = {
  provider: null,
  keys: {},
  address: null,
  rating: "g",
  loading: "proxy",
  searches: "device",
};

/** The `gifs` row, read field by field: one it cannot read leaves GIFs off. */
function readGifs(row: string | null): StoredGifs | null {
  if (row === null) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const keys: StoredGifs["keys"] = {};
  if (typeof parsed.keys === "object" && parsed.keys !== null)
    for (const [provider, key] of Object.entries(parsed.keys))
      if (isGifProvider(provider) && typeof key === "string" && key) keys[provider] = key;
  const pick = <T extends string>(values: readonly T[], value: unknown, fallback: T): T =>
    (values as readonly unknown[]).includes(value) ? (value as T) : fallback;
  return {
    provider: isGifProvider(parsed.provider) ? parsed.provider : null,
    keys,
    address: typeof parsed.address === "string" && parsed.address ? parsed.address : null,
    rating: pick(GIF_RATINGS, parsed.rating, NO_GIFS.rating),
    loading: pick(GIF_LOADING, parsed.loading, NO_GIFS.loading),
    searches: pick(GIF_SEARCHES, parsed.searches, NO_GIFS.searches),
  };
}

/**
 * The `message_rules` row (K25), read field by field: a field it cannot read
 * is as if never set, so a damaged row loosens a rule rather than refusing
 * every message.
 */
function readMessageRules(row: string | null): MessageRules | null {
  if (row === null) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const fallback = DEFAULT_MESSAGE_RULES;
  return {
    words: Array.isArray(parsed.words)
      ? parsed.words.filter((word): word is string => typeof word === "string" && !!word.trim())
      : fallback.words,
    wordAction: parsed.wordAction === "flag" ? "flag" : "block",
    linksFromMembersOnly: parsed.linksFromMembersOnly === true,
    maxMentions:
      typeof parsed.maxMentions === "number" &&
      Number.isInteger(parsed.maxMentions) &&
      parsed.maxMentions >= 1
        ? parsed.maxMentions
        : null,
    appsFollowRules: parsed.appsFollowRules === true,
  };
}

/**
 * The `experimental` row, read feature by feature: one it cannot read, or a
 * feature it does not name, is off, so a damaged row turns nothing on.
 */
function readExperimental(row: string | null): ExperimentalSettings | null {
  if (row === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const on = parsed as Record<string, unknown>;
  return Object.fromEntries(
    EXPERIMENTAL_FEATURES.map((feature) => [feature, on[feature] === true]),
  ) as ExperimentalSettings;
}

/** What each workspace setting holds. */
interface SettingValues {
  workspaceId: ID;
  workspaceName: string;
  accessPolicy: AccessPolicy;
  inviteOnlyBefore: boolean;
  linkPreviews: boolean;
  gifs: StoredGifs;
  ai: StoredAi;
  emojiAddingAdminsOnly: boolean;
  workspacePermissions: WorkspacePermissions;
  messageRules: MessageRules;
  welcome: WelcomeMessage;
  welcomeSender: ID | null;
  experimental: ExperimentalSettings;
  claimCode: string | null;
  icon: WorkspaceIcon | null;
  knownDeviceKey: string;
}

/** Every workspace setting, each declared once. */
export const SETTINGS: { [K in keyof SettingValues]: Setting<SettingValues[K]> } = {
  /** The workspace's id: made once, kept through renames, moves and restores. */
  workspaceId: {
    read: (row) => row("workspace_id") || null,
    write: (id) => [["workspace_id", id]],
    fallback: () => ulid(),
    kept: true,
  },
  workspaceName: {
    read: (row) => row(WORKSPACE_NAME_ROW) || null,
    write: (name) => [[WORKSPACE_NAME_ROW, name]],
    fallback: DEFAULT_WORKSPACE_NAME,
  },
  /**
   * Who may join. The older `invite_only` row is kept in step, since before
   * guest access it alone said who could join, and a workspace from then
   * keeps what it said until someone chooses (see `inviteOnlyBefore`).
   */
  accessPolicy: {
    read: (row) => {
      const policy = row("access_policy");
      return isAccessPolicy(policy) ? policy : null;
    },
    write: (policy) => [
      ["access_policy", policy],
      ["invite_only", policy === "invite_only" ? "1" : "0"],
    ],
    fallback: "invite_only",
  },
  /** What a workspace from before guest access said about invites. */
  inviteOnlyBefore: {
    read: (row) => (row("invite_only") === null ? null : row("invite_only") === "1"),
    write: (on) => [["invite_only", on ? "1" : "0"]],
    fallback: false,
  },
  /** Whether new messages get link previews (E2): on unless an owner or admin turned them off. */
  linkPreviews: {
    read: (row) => {
      const value = row("link_previews");
      return value === null ? null : value !== "off";
    },
    write: (on) => [["link_previews", on ? "on" : "off"]],
    fallback: true,
  },
  /** GIF search (K21): off, with no provider, until an owner or admin chooses one. */
  gifs: {
    read: (row) => readGifs(row("gifs")),
    write: (gifs) => [["gifs", JSON.stringify(gifs)]],
    fallback: NO_GIFS,
  },
  /** AI with the workspace's own model (K30): off until an owner or admin turns it on. */
  ai: AI_SETTING,
  /** Whether only the owner and admins may add custom emoji (J12): any member may until one says. */
  emojiAddingAdminsOnly: {
    read: (row) => {
      const value = row("emoji_adding");
      return value === null ? null : value === "admins";
    },
    write: (adminsOnly) => [["emoji_adding", adminsOnly ? "admins" : "members"]],
    fallback: false,
  },
  /** What each new member is sent (K26): off, with no words, until an owner or admin says. */
  welcome: {
    read: (row) => {
      const text = row("welcome_text");
      return text === null ? null : { enabled: row("welcome") === "on", text };
    },
    write: ({ enabled, text }) => [
      ["welcome", enabled ? "on" : "off"],
      ["welcome_text", text],
    ],
    fallback: { enabled: false, text: "" },
  },
  /** The account the workspace sends its welcome from (K26), made the first time one is sent. */
  welcomeSender: {
    read: (row) => row("welcome_sender") || null,
    write: (id) => [["welcome_sender", id]],
    fallback: null,
  },
  /**
   * What the owner and admins keep to themselves (K23), a row for each that
   * one of them changed: "admins", or "groups:" and the ids of the groups
   * that also may (K33). A row that is missing or holds anything else means
   * everyone, as before these existed.
   */
  workspacePermissions: {
    read: (row) =>
      Object.fromEntries(
        WORKSPACE_PERMISSIONS.map((name) => [name, readHolders(row(PERMISSION_ROWS[name]))]),
      ) as WorkspacePermissions,
    write: (permissions) =>
      WORKSPACE_PERMISSIONS.map((name): Row => [
        PERMISSION_ROWS[name],
        writeHolders(permissions[name]),
      ]),
    fallback: DEFAULT_WORKSPACE_PERMISSIONS,
  },
  /** What the workspace checks every message for (K25): nothing, until an owner or admin says. */
  messageRules: {
    read: (row) => readMessageRules(row("message_rules")),
    write: (rules) => [["message_rules", JSON.stringify(rules)]],
    fallback: DEFAULT_MESSAGE_RULES,
  },
  /** Experimental features (Workspace settings → Experimental): each off until the owner turns it on. */
  experimental: {
    read: (row) => readExperimental(row("experimental")),
    write: (on) => [["experimental", JSON.stringify(on)]],
    fallback: NO_EXPERIMENTS,
  },
  /**
   * The code that claims a workspace nobody owns yet; null once claimed. The
   * claimed row is kept, empty, rather than removed.
   */
  claimCode: {
    read: (row) => row("claim_code") || null,
    write: (code) => [["claim_code", code ?? ""]],
    fallback: null,
  },
  /**
   * What the ids given to devices that sign in are signed with (S3), so a
   * sign-in can tell one this workspace gave for that account from a made-up
   * one. Made once and kept; replacing it makes every device a stranger again.
   */
  knownDeviceKey: {
    read: (row) => row("known_device_key") || null,
    write: (key) => [["known_device_key", key]],
    fallback: () => secretToken(),
    kept: true,
  },
  /** Rows that do not make a whole icon are read as none. */
  icon: {
    read: (row) => readStoredIcon(row),
    write: (icon) =>
      icon ? storedIconRows(icon) : Object.values(ICON_META_KEYS).map((key): Row => [key, null]),
    fallback: null,
  },
};

export type SettingName = keyof SettingValues;
export type SettingValue<K extends SettingName> = SettingValues[K];

export class Settings {
  constructor(private readonly rows: MetaRows) {}

  /** The setting, or its fallback while none is stored. */
  get<K extends SettingName>(name: K): SettingValue<K> {
    return this.value<SettingValue<K>>(SETTINGS[name]);
  }

  /**
   * A setting a feature declares beside its own code, such as push's keys,
   * read as `get` reads the workspace's.
   */
  value<T>(setting: Setting<T>): T {
    const stored = setting.read((key) => this.rows.getMeta(key));
    if (stored !== null) return stored;
    const value =
      typeof setting.fallback === "function" ? (setting.fallback as () => T)() : setting.fallback;
    if (setting.kept) this.write(setting, value);
    return value;
  }

  /** The setting as stored, or null when none valid is. */
  stored<K extends SettingName>(name: K): SettingValue<K> | null {
    const setting: Setting<SettingValue<K>> = SETTINGS[name];
    return setting.read((key) => this.rows.getMeta(key));
  }

  /** Writes the setting's rows. Call it inside a transaction to write them with other changes. */
  set<K extends SettingName>(name: K, value: SettingValue<K>): void {
    this.write<SettingValue<K>>(SETTINGS[name], value);
  }

  private write<T>(setting: Setting<T>, value: T): void {
    for (const [key, row] of setting.write(value)) {
      if (row === null) this.rows.deleteMeta(key);
      else this.rows.setMeta(key, row);
    }
  }

  /**
   * What an extension keeps, under keys of its own, apart from other
   * extensions' and from the workspace's settings.
   */
  extensionStorage(extension: string): ExtensionStorage {
    const prefix = `extension:${extension}:`;
    return {
      get: (key) => this.rows.getMeta(prefix + key),
      set: (key, value) => this.rows.setMeta(prefix + key, value),
      delete: (key) => this.rows.deleteMeta(prefix + key),
      list: (start) =>
        this.rows
          .listMeta(prefix + start)
          .map(({ key, value }) => ({ key: key.slice(prefix.length), value })),
    };
  }
}
