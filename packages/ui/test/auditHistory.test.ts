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

  it("names the experimental feature turned on or off", () => {
    const changed = (details: AuditEntry["details"]) =>
      say(
        entry("workspace.experimental_changed", {
          targetType: "workspace",
          targetId: null,
          details,
        }),
      );
    expect(changed({ fasterWrites: true })).toBe(
      "Alice turned on the experimental faster database writes",
    );
    expect(changed({ fasterWrites: false })).toBe(
      "Alice turned off the experimental faster database writes",
    );
    expect(changed({ somethingLater: true })).toBe("Alice changed the experimental features");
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
      "workspace.ai_tested",
      "workspace.emoji_adding_changed",
      "workspace.experimental_changed",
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
      "app.signing_secret_shown",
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
