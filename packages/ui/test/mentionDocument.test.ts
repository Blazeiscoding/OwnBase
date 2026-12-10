import type { Channel, User } from "@ownbase/protocol";
import { describe, expect, it } from "vitest";
import {
  projectMentions,
  replaceShown,
  shownEdit,
  shownPosition,
  storedPosition,
} from "../src/lib/mentionDocument.js";

const person = (id: string, displayName: string): User => ({
  id,
  handle: id.toLowerCase(),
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

const names = {
  users: { U_SAM: person("U_SAM", "Sam Rivera"), U_SAM2: person("U_SAM2", "Sam Rivera") },
  channels: { C_GEN: { id: "C_GEN", name: "general" } as Channel },
};

/** Applies a box's change to stored text, as the composer does. */
function type(stored: string, after: string, caret?: number) {
  const doc = projectMentions(stored, names);
  const edit = shownEdit(doc.shown, after, caret);
  return replaceShown(doc, edit.start, edit.end, edit.inserted).stored;
}

describe("what a message box shows for its stored text", () => {
  it("reads mentions as names and keeps the stored text exactly", () => {
    const stored = "Hi <@U_SAM>, <!here> and <!channel> see <#C_GEN> <!everyone>";
    const doc = projectMentions(stored, names);
    expect(doc.shown).toBe("Hi @Sam Rivera, @here and @channel see #general @channel");
    expect(doc.segments.map((s) => s.stored).join("")).toBe(stored);
  });

  it("reads a user group by its handle now and keeps its token, label and all (J13)", () => {
    const groups = {
      G1: { id: "G1", handle: "design", name: "Design", description: "", memberIds: [] },
    };
    const stored = "ask <!subteam^G1|@old> and <!subteam^G9|@gone>";
    const doc = projectMentions(stored, { ...names, groups });
    expect(doc.shown).toBe("ask @design and @gone");
    expect(doc.segments.filter((s) => s.mention).map((s) => s.stored)).toEqual([
      "<!subteam^G1|@old>",
      "<!subteam^G9|@gone>",
    ]);
    expect(replaceShown(doc, doc.shown.length, doc.shown.length, "!").stored).toBe(`${stored}!`);
  });

  it("tells two people with the same name apart by what it stores", () => {
    const doc = projectMentions("<@U_SAM> <@U_SAM2>", names);
    expect(doc.shown).toBe("@Sam Rivera @Sam Rivera");
    expect(type(doc.stored, `${doc.shown}!`)).toBe("<@U_SAM> <@U_SAM2>!");
  });
});

describe("an edit to what the box shows", () => {
  it("turns a mention whose label is edited into ordinary text, never another mention", () => {
    expect(type("<@U_SAM> hi", "@Sam Rivra hi", 8)).toBe("@Sam Rivra hi");
    expect(type("<!here> now", "@her now", 4)).toBe("@her now");
  });

  it("never makes a typed or pasted name a mention", () => {
    expect(type("", "@Sam Rivera")).toBe("@Sam Rivera");
    expect(type("", "@here")).toBe("@here");
  });
});

describe("positions between what is shown and what is stored", () => {
  const doc = projectMentions("x <@U_SAM> y", names);
  it("map plain text one to one and a mention's edges to its token's", () => {
    expect(storedPosition(doc, 1)).toBe(1);
    expect(storedPosition(doc, 2)).toBe(2);
    expect(storedPosition(doc, 13)).toBe(10);
    expect(storedPosition(doc, 15)).toBe(12);
    expect(shownPosition(doc, 10)).toBe(13);
    expect(shownPosition(doc, 12)).toBe(15);
  });
});
