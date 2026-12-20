import { GROUP_COLORS, type GroupColor, type ID, type UserGroup } from "@ownbase/protocol";
import type { DatabaseSync } from "node:sqlite";
import { oneOfOrNull, shape, type RowOf } from "../core/rows.js";
import { ulid } from "../ids.js";

const COLORS = Object.fromEntries(GROUP_COLORS.map((color) => [color, true])) as Record<
  GroupColor,
  true
>;
const groupRow = shape({
  id: "text",
  handle: "text",
  name: "text",
  description: "text",
  color: oneOfOrNull(COLORS),
});
const GROUP_COLUMNS = "id, handle, name, description, color";
const memberRow = shape({ group_id: "text", user_id: "text" });
const channelRow = shape({ group_id: "text", channel_id: "text" });
const userRow = shape({ user_id: "text" });
const channelIdRow = shape({ channel_id: "text" });
const idRow = shape({ group_id: "text" });

/** The workspace's user groups (J13), who is in each, and their default channels (K33). */
export class GroupStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Every group with its people, by handle. */
  list(): UserGroup[] {
    const members = this.byGroup(
      memberRow
        .all(this.db.prepare("SELECT group_id, user_id FROM user_group_members ORDER BY user_id"))
        .map((row) => [row.group_id, row.user_id]),
    );
    const channels = this.byGroup(
      channelRow
        .all(
          this.db.prepare(
            "SELECT group_id, channel_id FROM user_group_channels ORDER BY channel_id",
          ),
        )
        .map((row) => [row.group_id, row.channel_id]),
    );
    return groupRow
      .all(this.db.prepare(`SELECT ${GROUP_COLUMNS} FROM user_groups ORDER BY handle`))
      .map((row) => toGroup(row, members.get(row.id) ?? [], channels.get(row.id) ?? []));
  }

  get(id: ID): UserGroup | null {
    const row = groupRow.get(
      this.db.prepare(`SELECT ${GROUP_COLUMNS} FROM user_groups WHERE id = ?`),
      id,
    );
    if (!row) return null;
    const memberIds = userRow
      .all(
        this.db.prepare(
          "SELECT user_id FROM user_group_members WHERE group_id = ? ORDER BY user_id",
        ),
        id,
      )
      .map((member) => member.user_id);
    return toGroup(row, memberIds, this.channelIdsOf(id));
  }

  /** Whether a group has this handle now. */
  hasHandle(handle: string): boolean {
    return this.db.prepare("SELECT 1 FROM user_groups WHERE handle = ?").get(handle) !== undefined;
  }

  /** The groups one person is in now. */
  idsOf(userId: ID): ID[] {
    return idRow
      .all(this.db.prepare("SELECT group_id FROM user_group_members WHERE user_id = ?"), userId)
      .map((row) => row.group_id);
  }

  /** The groups each of these people is in now, in one read; someone in none is left out. */
  idsOfEach(userIds: readonly ID[]): Map<ID, ID[]> {
    const rows = memberRow.all(
      this.db.prepare(
        `SELECT group_id, user_id FROM user_group_members
         WHERE user_id IN (SELECT value FROM json_each(?))`,
      ),
      JSON.stringify(userIds),
    );
    return this.byGroup(rows.map((row) => [row.user_id, row.group_id]));
  }

  /** "@handle" of each of these groups that still exists, in the order given. */
  handlesOf(ids: readonly ID[]): string[] {
    return ids.flatMap((id) => {
      const group = this.get(id);
      return group ? [`@${group.handle}`] : [];
    });
  }

  /** A group's default channels (K33). */
  channelIdsOf(id: ID): ID[] {
    return channelIdRow
      .all(
        this.db.prepare(
          "SELECT channel_id FROM user_group_channels WHERE group_id = ? ORDER BY channel_id",
        ),
        id,
      )
      .map((row) => row.channel_id);
  }

  /**
   * The people of these groups who are in this conversation and active: whom
   * mentioning the groups there names. Nobody outside it is named, and nobody
   * is added to it.
   */
  namedIn(channelId: ID, groupIds: Iterable<ID>): ID[] {
    const ids = [...groupIds];
    if (ids.length === 0) return [];
    return userRow
      .all(
        this.db.prepare(
          `SELECT DISTINCT ugm.user_id FROM user_group_members ugm
           JOIN channel_members cm ON cm.user_id = ugm.user_id AND cm.channel_id = ?
           JOIN users u ON u.id = ugm.user_id
           WHERE ugm.group_id IN (${ids.map(() => "?").join(",")}) AND u.deactivated = 0`,
        ),
        channelId,
        ...ids,
      )
      .map((row) => row.user_id);
  }

  /** Makes one; the caller has checked the handle is free and the people and channels real. */
  create(
    input: {
      handle: string;
      name: string;
      description: string;
      memberIds: ID[];
      color: GroupColor | null;
      channelIds: ID[];
    },
    createdBy: ID,
    now = Date.now(),
  ): UserGroup {
    const id = ulid(now);
    this.db
      .prepare(
        "INSERT INTO user_groups (id, handle, name, description, color, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, input.handle, input.name, input.description, input.color, createdBy, now);
    this.setMembers(id, input.memberIds);
    this.setChannels(id, input.channelIds);
    return this.get(id)!;
  }

  update(
    id: ID,
    patch: {
      handle?: string;
      name?: string;
      description?: string;
      memberIds?: ID[];
      color?: GroupColor | null;
      channelIds?: ID[];
    },
  ): UserGroup {
    const columns = (["handle", "name", "description", "color"] as const).filter(
      (key) => patch[key] !== undefined,
    );
    if (columns.length > 0)
      this.db
        .prepare(`UPDATE user_groups SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
        .run(...columns.map((c) => patch[c]!), id);
    if (patch.memberIds) this.setMembers(id, patch.memberIds);
    if (patch.channelIds) this.setChannels(id, patch.channelIds);
    return this.get(id)!;
  }

  delete(id: ID): boolean {
    return this.db.prepare("DELETE FROM user_groups WHERE id = ?").run(id).changes > 0;
  }

  private setMembers(id: ID, memberIds: readonly ID[]): void {
    this.db.prepare("DELETE FROM user_group_members WHERE group_id = ?").run(id);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)",
    );
    for (const userId of memberIds) insert.run(id, userId);
  }

  private setChannels(id: ID, channelIds: readonly ID[]): void {
    this.db.prepare("DELETE FROM user_group_channels WHERE group_id = ?").run(id);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO user_group_channels (group_id, channel_id) VALUES (?, ?)",
    );
    for (const channelId of channelIds) insert.run(id, channelId);
  }

  private byGroup(pairs: [ID, ID][]): Map<ID, ID[]> {
    const map = new Map<ID, ID[]>();
    for (const [groupId, id] of pairs) {
      const list = map.get(groupId) ?? [];
      list.push(id);
      map.set(groupId, list);
    }
    return map;
  }
}

function toGroup(
  row: RowOf<typeof groupRow.columns>,
  memberIds: ID[],
  channelIds: ID[],
): UserGroup {
  const { color, ...rest } = row;
  return {
    ...rest,
    memberIds,
    ...(color ? { color } : {}),
    ...(channelIds.length > 0 ? { channelIds } : {}),
  };
}
