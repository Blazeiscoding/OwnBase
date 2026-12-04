import { describe, expect, it } from "vitest";
import type { AuditAction, AuditEntry, ID, User } from "@ownbase/protocol";
import { describeAuditEntry } from "../src/components/AuditHistory.js";

const person = (id: ID, displayName: string): User => ({
  id,
  handle: displayName.toLowerCase(),
  displayName,
  role: "member",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
});

const users: Record<ID, User> = {
  A: person("A", "Alice"),
  B: person("B", "Bob"),
  J: person("J", "James"),
};

const entry = (action: AuditAction, overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  id: "E1",
  at: 0,
  actorId: "A",
  action,
  targetType: "user",
  targetId: "B",
  details: {},
  ...overrides,
});

const say = (e: AuditEntry, selfId?: ID) => describeAuditEntry(e, users, selfId);

describe("an entry, as an administrator would say it", () => {
  it("names who did it and to whom", () => {
    expect(say(entry("user.deactivated"))).toBe("Alice deactivated Bob");
    expect(say(entry("user.role_changed", { details: { from: "member", to: "admin" } }))).toBe(
      "Alice changed Bob's role from member to admin",
    );
  });

  it("calls the person reading it 'you'", () => {
    expect(say(entry("user.reactivated"), "A")).toBe("You reactivated Bob");
    expect(say(entry("user.password_reset", { actorId: "B", targetId: "A" }), "A")).toBe(
      "Bob reset your password",
    );
  });

  it("attributes a command-line recovery to the host, since nobody was signed in", () => {
    expect(say(entry("account.recovered", { actorId: null, details: { madeOwner: true } }))).toBe(
      "The host recovered Bob's account from the server's command line and made them the owner",
    );
  });

  it("names the part of the server that made a change nobody signed in made (P10)", () => {
    expect(
      say(entry("user.deactivated", { actorId: null, details: { by: "SCIM provisioning" } })),
    ).toBe("SCIM provisioning deactivated Bob");
    expect(say(entry("user.reactivated", { actorId: null, details: { by: "" } }))).toBe(
      "The host reactivated Bob",
    );
  });

  it("says an app's name, and never more of a URL than its host", () => {
    expect(
      say(entry("app.token_replaced", { targetType: "app", details: { name: "Deploy Bot" } })),
    ).toBe("Alice replaced Deploy Bot's bot token");
    expect(
      say(
        entry("command.created", {
          targetType: "command",
          details: { name: "Deploy Bot", command: "/deploy", host: "ci.internal:8080" },
        }),
      ),
    ).toBe("Alice added /deploy to Deploy Bot, calling ci.internal:8080");
    expect(
      say(
        entry("app.scopes_changed", {
          targetType: "app",
          details: { name: "Deploy Bot", added: "channels:history", removed: "chat:write.public" },
        }),
      ),
    ).toBe(
      "Alice changed what Deploy Bot may do: allowed channels:history and took away chat:write.public",
    );
  });

  it("gets a possessive right for a name ending in s", () => {
    expect(say(entry("user.password_reset", { targetId: "J" }))).toBe(
      "Alice reset James' password",
    );
  });

  it("still reads when the person has since gone from the list", () => {
    expect(say(entry("user.deactivated", { actorId: "GONE", targetId: "ALSO_GONE" }))).toBe(
      "Someone deactivated an account",
    );
  });

  it("says what the workspace was renamed to, and who may join it now", () => {
    expect(
      say(entry("workspace.renamed", { details: { from: "Rocket Team", to: "Blue Team" } })),
    ).toBe("Alice renamed the workspace from Rocket Team to Blue Team");
    expect(
      say(
        entry("workspace.access_policy_changed", {
          actorId: null,
          details: { from: "account_required", to: "guest_allowed" },
        }),
      ),
    ).toBe("The host changed who can join to anyone, guests included");
    expect(say(entry("workspace.access_policy_changed", { details: { to: "everyone" } }))).toBe(
      "Alice changed who can join",
    );
  });

  it("says whether the workspace's icon was changed or removed", () => {
    expect(
      say(
        entry("workspace.icon_changed", {
          details: { change: "set", type: "image/webp", bytes: 9000 },
        }),
      ),
    ).toBe("Alice changed the workspace's icon");
    expect(
      say(entry("workspace.icon_changed", { actorId: null, details: { change: "removed" } })),
    ).toBe("The host removed the workspace's icon");
  });

  it("says which user group was made, changed or deleted, and how (J13)", () => {
    const group = { targetType: "group" as const, targetId: "G1" };
    expect(
      say(entry("group.created", { ...group, details: { handle: "design", members: 3 } })),
    ).toBe("Alice made the group @design with 3 people");
    expect(
      say(entry("group.created", { ...group, details: { handle: "design", members: 1 } })),
    ).toBe("Alice made the group @design with 1 person");
    expect(
      say(
        entry("group.updated", {
          ...group,
          details: { handle: "design", previousHandle: "ui", added: 2, removed: 1 },
        }),
      ),
    ).toBe("Alice renamed the group @ui to @design, added 2 people and removed 1 person");
    expect(
      say(entry("group.updated", { ...group, details: { handle: "design", removed: 1 } })),
    ).toBe("Alice removed 1 person from @design");
    expect(
      say(
        entry("group.updated", { ...group, details: { handle: "design", added: 2, removed: 1 } }),
      ),
    ).toBe("Alice added 2 people to @design and removed 1 person");
    expect(say(entry("group.updated", { ...group, details: { handle: "design" } }))).toBe(
      "Alice changed the group @design",
    );
    expect(say(entry("group.deleted", { ...group, details: { handle: "design" } }))).toBe(
      "Alice deleted the group @design",
    );
  });

  it("says which custom emoji was added or removed, and who may add them", () => {
    const emoji = { targetType: "emoji" as const, targetId: "E1" };
    expect(say(entry("emoji.added", { ...emoji, details: { name: "party-parrot" } }))).toBe(
      "Alice added the emoji :party-parrot:",
    );
    expect(say(entry("emoji.removed", { ...emoji, details: { name: "party-parrot" } }))).toBe(
      "Alice removed the emoji :party-parrot:",
    );
    expect(say(entry("workspace.emoji_adding_changed", { details: { adminsOnly: true } }))).toBe(
      "Alice kept adding emoji to admins",
    );
    expect(say(entry("workspace.emoji_adding_changed", { details: { adminsOnly: false } }))).toBe(
      "Alice let every member add emoji",
    );
    expect(say(entry("workspace.welcome_changed", { details: { enabled: true } }))).toBe(
      "Alice turned on the welcome message",
    );
    expect(say(entry("workspace.welcome_changed", { details: { enabled: false } }))).toBe(
      "Alice turned off the welcome message",
    );
  });

  it("says which workspace permissions changed, and to whom", () => {
    const changed = (details: Record<string, string>) =>
      say(entry("workspace.permissions_changed", { details }));
    expect(changed({ notifyChannel: "admins" })).toBe(
      "Alice let only owners and admins use @channel and @here",
    );
    expect(
      changed({
        createPublicChannels: "admins",
        createPrivateChannels: "admins",
        invitePeople: "everyone",
      }),
    ).toBe(
      "Alice let only owners and admins create public channels and create private channels, and let everyone invite people",
    );
    expect(changed({})).toBe("Alice changed the workspace's permissions");
    // Groups by their handles when it changed (K33).
    expect(changed({ createPublicChannels: "@leads, @ops", notifyChannel: "admins" })).toBe(
      "Alice let only owners and admins use @channel and @here, and let only owners, admins, @leads and @ops create public channels",
    );
  });

  it("says who was timed out, for how long and why, and who changed slowmode where", () => {
    expect(
      say(entry("user.timed_out", { details: { seconds: 86_400, reason: "Spamming links" } })),
    ).toBe("Alice timed out Bob for a day: “Spamming links”");
    expect(say(entry("user.timed_out", { details: { seconds: 3600 } }))).toBe(
      "Alice timed out Bob for an hour",
    );
    expect(say(entry("user.timeout_ended"))).toBe("Alice ended Bob's time out");
    const slowmode = (details: Record<string, string | number>) =>
      say(entry("channel.slowmode_changed", { targetType: "channel", targetId: "C1", details }));
    expect(slowmode({ name: "general", from: 0, to: 30 })).toBe(
      "Alice set slowmode in #general to one message every 30 seconds",
    );
    expect(slowmode({ name: "general", from: 30, to: 300 })).toBe(
      "Alice set slowmode in #general to one message every 5 minutes",
    );
    expect(slowmode({ name: "general", from: 300, to: 0 })).toBe(
      "Alice turned off slowmode in #general",
    );
  });

  it("says who made and downloaded a copy of the workspace", () => {
    const copy = { targetType: "workspace" as const, targetId: null };
    expect(say(entry("workspace.copy_made", copy))).toBe(
      "Alice made a copy of the workspace to download",
    );
    expect(say(entry("workspace.copy_downloaded", { ...copy, details: { bytes: 9 } }), "A")).toBe(
      "You downloaded a copy of the workspace",
    );
  });

  it("finishes an extension's sentence with what it says was done (P12)", () => {
    const held = { targetType: "workspace" as const, targetId: null };
    expect(
      say(entry("extension.action", { ...held, details: { did: "changed the legal hold" } })),
    ).toBe("Alice changed the legal hold");
    expect(
      say(
        entry("extension.action", {
          ...held,
          actorId: null,
          details: { did: "stopped sending the record to a webhook" },
        }),
      ),
    ).toBe("The host stopped sending the record to a webhook");
  });

  it("says what was done about a reported message, and how many reported it", () => {
    expect(say(entry("report.resolved", { details: { resolution: "dismiss", reports: 1 } }))).toBe(
      "Alice dismissed a report about Bob's message",
    );
    expect(
      say(entry("report.resolved", { details: { resolution: "deactivate", reports: 3 } })),
    ).toBe("Alice removed Bob's message after 3 reports");
  });

  it("says what changed in the message rules, and which rule stopped a message, never the words", () => {
    expect(
      say(
        entry("workspace.message_rules_changed", {
          details: { wordsAdded: 2, wordsRemoved: 1, wordAction: "flag", maxMentions: 3 },
        }),
      ),
    ).toBe(
      "Alice changed the message rules: added 2 words, removed 1 word, set listed words to be sent and reported and limited mentions to 3 a message",
    );
    expect(
      say(entry("workspace.message_rules_changed", { details: { linksFromMembersOnly: true } })),
    ).toBe("Alice changed the message rules: kept links to members");
    expect(
      say(
        entry("message.blocked_by_rule", {
          targetType: "channel",
          details: { rule: "word", name: "general" },
        }),
      ),
    ).toBe(
      "A message rule stopped a message from Alice in #general: it had a word the workspace does not allow",
    );
    expect(say(entry("message.blocked_by_rule", { details: { rule: "mentions" } }))).toBe(
      "A message rule stopped a message from Alice: it mentioned too many people",
    );
  });

  it("has a sentence for every action the server records", () => {
    const actions: AuditAction[] = [
      "user.role_changed",
      "user.deactivated",
      "user.reactivated",
      "user.password_reset",
      "user.two_step_reset",
      "report.resolved",
      "user.invite_permission_granted",
      "user.invite_permission_removed",
      "account.recovered",
      "workspace.ownership_transferred",
      "workspace.renamed",
      "workspace.access_policy_changed",
      "workspace.icon_changed",
      "workspace.link_previews_changed",
      "workspace.gifs_changed",
      "workspace.emoji_adding_changed",
      "workspace.permissions_changed",
      "workspace.message_rules_changed",
      "message.blocked_by_rule",
      "user.timed_out",
      "user.timeout_ended",
      "channel.slowmode_changed",
      "workspace.welcome_changed",
      "emoji.added",
      "emoji.removed",
      "group.created",
      "group.updated",
      "group.deleted",
      "workspace.copy_made",
      "workspace.copy_downloaded",
      "app.created",
      "app.deleted",
      "app.token_replaced",
      "app.signing_secret_replaced",
      "app.interactivity_url_changed",
      "app.scopes_changed",
      "app.app_token_replaced",
      "app.app_token_revoked",
      "app.receive_changed",
      "webhook.created",
      "webhook.url_replaced",
      "webhook.deleted",
      "command.created",
      "command.deleted",
      "subscription.created",
      "subscription.retried",
      "subscription.deleted",
      "invite.created",
      "invite.revoked",
      "extension.action",
    ];
    for (const action of actions) {
      // With every detail an entry can carry, and with none: an entry from a
      // newer server, or missing a field, reads shorter rather than broken.
      const full = {
        name: "Bot",
        host: "ci.internal",
        retried: 2,
        from: "member",
        to: "admin",
        command: "/deploy",
      };
      for (const details of [full, {}]) {
        const sentence = say(entry(action, { details }));
        expect(sentence, action).toMatch(/^[A-Z]/);
        expect(sentence, action).not.toMatch(/undefined|null|\[object/);
      }
    }
  });
});
