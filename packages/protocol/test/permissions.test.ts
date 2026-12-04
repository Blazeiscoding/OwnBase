import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_PERMISSIONS,
  type Channel,
  type Role,
  type User,
  type WorkspacePermissions,
} from "../src/entities.js";
import {
  changePersonRefusal,
  holdersInWords,
  mayAddEmoji,
  mayCreateChannel,
  mayInvitePeople,
  mayManageInvite,
  mayPostInChannel,
  mayRemoveEmoji,
  mayUnder,
} from "../src/permissions.js";

const person = (id: string, role: Role) => ({ id, role });

describe("who may", () => {
  it("add emoji: any member, or only admins when the workspace says so; never a guest", () => {
    expect(mayAddEmoji("member", false)).toBe(true);
    expect(mayAddEmoji("member", true)).toBe(false);
    expect(mayAddEmoji("admin", true)).toBe(true);
    expect(mayAddEmoji("owner", true)).toBe(true);
    expect(mayAddEmoji("guest", false)).toBe(false);
    expect(mayAddEmoji(undefined, false)).toBe(false);
  });

  it("remove an emoji: whoever added it, or an admin", () => {
    const emoji = { createdBy: "U1" };
    expect(mayRemoveEmoji(person("U1", "member"), emoji)).toBe(true);
    expect(mayRemoveEmoji(person("U2", "member"), emoji)).toBe(false);
    expect(mayRemoveEmoji(person("U2", "admin"), emoji)).toBe(true);
    expect(mayRemoveEmoji(person("U1", "guest"), emoji)).toBe(false);
    expect(mayRemoveEmoji(null, emoji)).toBe(false);
  });

  it("see and revoke an invite code: whoever made it, or an admin", () => {
    const invite = { createdBy: "U1" };
    expect(mayManageInvite(person("U1", "member"), invite)).toBe(true);
    expect(mayManageInvite(person("U2", "member"), invite)).toBe(false);
    expect(mayManageInvite(person("U2", "owner"), invite)).toBe(true);
    expect(mayManageInvite(undefined, invite)).toBe(false);
  });

  it("change someone: not yourself, never the owner, another admin only as the owner", () => {
    const admin = person("A", "admin");
    expect(changePersonRefusal(admin, admin)).toBe("self");
    expect(changePersonRefusal(admin, person("O", "owner"))).toBe("owner");
    expect(changePersonRefusal(admin, person("B", "admin"))).toBe("admin");
    expect(changePersonRefusal(person("O", "owner"), person("B", "admin"))).toBeNull();
    expect(changePersonRefusal(admin, person("M", "member"))).toBeNull();
    expect(changePersonRefusal(admin, person("G", "guest"))).toBeNull();
  });
});

describe("permissions that name user groups (K33)", () => {
  const leads: WorkspacePermissions = {
    ...DEFAULT_WORKSPACE_PERMISSIONS,
    createPublicChannels: { groups: ["G-leads", "G-ops"] },
    notifyChannel: { groups: ["G-leads"] },
  };

  it.each([
    ["owner", [], true],
    ["admin", [], true],
    ["member", ["G-leads"], true],
    ["member", ["G-ops"], true],
    ["member", ["G-design"], false],
    ["member", [], false],
    ["guest", ["G-leads"], false],
    [undefined, ["G-leads"], false],
  ] as const)("let %s in %j create a public channel: %s", (role, groups, may) => {
    expect(mayCreateChannel(leads, "public", role, groups)).toBe(may);
  });

  it("keep everyone and admins-only as K23 has them", () => {
    expect(mayCreateChannel(leads, "private", "member", [])).toBe(true);
    expect(mayCreateChannel(leads, "private", "guest", [])).toBe(false);
    const admins = { ...leads, createPrivateChannels: "admins" as const };
    expect(mayCreateChannel(admins, "private", "member", ["G-leads"])).toBe(false);
  });

  it("give a guest in a named group no @channel, though everyone would", () => {
    expect(mayUnder(leads, "notifyChannel", "guest", ["G-leads"])).toBe(false);
    expect(mayUnder(DEFAULT_WORKSPACE_PERMISSIONS, "notifyChannel", "guest")).toBe(true);
    expect(mayUnder(leads, "notifyChannel", "member", ["G-leads"])).toBe(true);
  });

  it("still need a member's own permission to invite", () => {
    const inviting = { ...leads, invitePeople: { groups: ["G-leads"] } };
    expect(mayInvitePeople({ role: "member", canInvite: true }, inviting, ["G-leads"])).toBe(true);
    expect(mayInvitePeople({ role: "member", canInvite: false }, inviting, ["G-leads"])).toBe(
      false,
    );
    expect(mayInvitePeople({ role: "member", canInvite: true }, inviting, [])).toBe(false);
  });

  it("say who holds one after Only", () => {
    expect(holdersInWords(["owners", "admins"], [])).toBe("owners and admins");
    expect(holdersInWords(["owners", "admins"], ["@leads"])).toBe("owners, admins and @leads");
    expect(holdersInWords(["channel managers", "admins"], ["@comms", "@leads"])).toBe(
      "channel managers, admins, @comms and @leads",
    );
  });
});

describe("posting in an announcement channel with groups (K33)", () => {
  const user = (role: Role, more: Partial<User> = {}): User =>
    ({ id: "U1", role, deactivated: false, isBot: false, ...more }) as User;
  const news: Channel = {
    id: "C1",
    type: "public",
    name: "news",
    topic: "",
    description: "",
    creatorId: "U0",
    archived: false,
    createdAt: 0,
    managerIds: [],
    whoCanPost: "managers",
    postGroups: ["G-comms"],
  };

  it.each([
    ["a member in the group", user("member"), ["G-comms"], true],
    ["a member outside it", user("member"), ["G-design"], false],
    ["a guest in it", user("guest"), ["G-comms"], false],
    ["a deactivated member in it", user("member", { deactivated: true }), ["G-comms"], false],
    ["an admin in no group", user("admin"), [], true],
  ] as const)("lets %s post: %s", (_who, who, groups, may) => {
    expect(mayPostInChannel(who, news, true, groups)).toBe(may);
  });

  it("lets everyone post where everyone may, whatever groups say", () => {
    const open = { ...news, whoCanPost: undefined, postGroups: undefined };
    expect(mayPostInChannel(user("member"), open, true, [])).toBe(true);
  });
});
