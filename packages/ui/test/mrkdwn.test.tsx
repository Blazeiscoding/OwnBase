import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createStore } from "zustand/vanilla";
import type { WorkspaceClient } from "@ownbase/client-core";
import { escapeMrkdwn, type Channel, type ID, type User } from "@ownbase/protocol";
import { Mrkdwn } from "../src/components/Mrkdwn.js";
import { codeLanguage } from "../src/lib/codeColours.js";
import { ClientContext } from "../src/context.js";

const users: Record<ID, User> = {
  U1: {
    id: "U1",
    handle: "alice",
    displayName: "Alice",
    role: "member",
    canInvite: true,
    statusText: "",
    statusEmoji: "",
    isBot: false,
    deactivated: false,
    dndUntil: null,
    createdAt: 0,
  },
};
const channels: Record<ID, Channel> = {
  C1: {
    id: "C1",
    type: "public",
    name: "general",
    topic: "",
    description: "",
    creatorId: "U1",
    archived: false,
    createdAt: 0,
  },
};

const render = (text: string) =>
  renderToStaticMarkup(<Mrkdwn text={text} users={users} channels={channels} />);

describe("Mrkdwn", () => {
  it("formats bold, italic, strike and code", () => {
    const html = render("*bold* _italic_ ~gone~ `code`");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<s>gone</s>");
    expect(html).toContain(">code<");
  });

  it("leaves what ends a sentence out of an address typed into it", () => {
    const hrefs = (text: string) => [...render(text).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs("See https://example.com/docs. Or https://example.com/a, then")).toEqual([
      "https://example.com/docs",
      "https://example.com/a",
    ]);
    expect(render("Is it https://example.com/q?")).toContain(">https://example.com/q</a>?");
    // A bracket the address opened is its own; one around it is not.
    expect(hrefs("(https://en.wikipedia.org/wiki/Tea_(drink))")).toEqual([
      "https://en.wikipedia.org/wiki/Tea_(drink)",
    ]);
    expect(hrefs("(see https://example.com/x)")).toEqual(["https://example.com/x"]);
    expect(hrefs("https://example.com/search?q=a&b=c")).toEqual([
      "https://example.com/search?q=a&amp;b=c",
    ]);
  });

  it("renders escaped text back exactly as it was written", () => {
    // The other half of what the server's /shrug does. Unescaped, the
    // underscores pair up and the arms vanish into an <em>.
    const art = "¯\\_(ツ)_/¯";
    const html = render(`guess so ${escapeMrkdwn(art)}`);
    expect(html).not.toContain("<em>");
    expect(html).toContain(`guess so ${art}`);
  });

  it("never treats an escaped character as a delimiter", () => {
    // Both ends escaped, so there is no italic run at all — the rest of the
    // line is untouched either way.
    const html = render("\\_not italic\\_ and *bold*");
    expect(html).not.toContain("<em>");
    expect(html).toContain("_not italic_");
    expect(html).toContain("<strong>bold</strong>");
  });

  it("renders mentions and channel links by name", () => {
    const html = render("hi <@U1> see <#C1>");
    expect(html).toContain("@Alice");
    expect(html).toContain("#general");
  });

  describe("a code block's language word (J15)", () => {
    it("reads a known language alone on the fence line, and does not draw it", () => {
      expect(codeLanguage("ts\nconst x = 1;\n")).toEqual({
        language: "typescript",
        code: "const x = 1;\n",
      });
      expect(render("```ts\nconst x = 1;\n```")).toMatch(/<code[^>]*>const x = 1;<\/code>/);
    });
  });

  describe("quoted lines", () => {
    it("draws consecutive > lines as one quote, formatted, and leaves the rest as it was", () => {
      const html = render("Earlier:\n> it *does* ship\n>today\nAgreed.");
      expect(html).toContain(
        '<blockquote dir="auto" class="my-0.5 block border-s-2 border-edge ps-2 text-ink-dim">it <strong>does</strong> ship\ntoday</blockquote>',
      );
      // The quote is a block, so the breaks at its edges are not drawn twice.
      expect(html).toContain("Earlier:<blockquote");
      expect(html).toContain("</blockquote>Agreed.");
    });
  });

  describe("lists", () => {
    it("draws lines starting -, * or • as one bulleted list, formatted, as a block", () => {
      const html = render("Bring:\n- *snacks*\n* a `cable`\n• @nobody's mug\nThanks.");
      expect(html).toContain(
        '<ul dir="auto" class="my-0.5 block list-disc ps-5 marker:text-ink-dim"><li><strong>snacks</strong></li><li>a <code',
      );
      expect(html).toContain("<li>@nobody&#x27;s mug</li></ul>");
      // A block, so the breaks at its edges are not drawn twice.
      expect(html).toContain("Bring:<ul");
      expect(html).toContain("</ul>Thanks.");
    });

    it("numbers lines starting 1. or 1), counting on from the first number", () => {
      const html = render("1. plan\n1) build\n7. ship");
      expect(html).toContain(
        '<ol dir="auto" class="my-0.5 block list-decimal ps-6 marker:text-ink-dim"><li>plan</li><li>build</li><li>ship</li></ol>',
      );
      expect(render("3. third\n4. fourth")).toContain('<ol start="3"');
    });
  });

  describe("links in angle brackets, as apps send them", () => {
    it("shows a label in place of the address, and names the address in its title", () => {
      const html = render("Build <https://ci.example.com/runs/7|run 7> failed");
      expect(html).toContain('href="https://ci.example.com/runs/7"');
      expect(html).toContain('title="https://ci.example.com/runs/7"');
      expect(html).toContain(">run 7</a>");
      expect(html).not.toContain("|");
    });

    it("names the real site beside a label that reads as another one's address", () => {
      const html = render("<https://evil.example.net/login|https://bank.example.com>");
      expect(html).toContain(">https://bank.example.com</a>");
      expect(html).toContain("(evil.example.net)");
      // A label naming the site it goes to, or a part of it, needs nothing more.
      expect(render("<https://docs.example.com/x|example.com docs>")).not.toContain("(");
      expect(render("<https://example.com/x|example.com>")).not.toContain("(example.com)");
    });

    it("makes links only of web addresses", () => {
      const html = render("<javascript:alert(1)|click me>");
      expect(html).not.toContain("<a");
      expect(html).toContain("&lt;javascript:alert(1)|click me&gt;");
    });
  });
});

describe("Mrkdwn in Hebrew or Arabic", () => {
  it("lets each quote and list take its direction from its words, and keeps code left to right", () => {
    const html = render("> ציטוט קצר\n- פריט ראשון\n1. أول\n```\nconst x = 1;\n```");
    expect(html).toMatch(/<blockquote dir="auto"[^>]*border-s-2[^>]*ps-2/);
    expect(html).toMatch(/<ul dir="auto"[^>]*ps-5/);
    expect(html).toMatch(/<ol dir="auto"[^>]*ps-6/);
    expect(html).toMatch(/<code dir="ltr"/);
  });
});

describe("Mrkdwn with a workspace's own emoji (J12)", () => {
  const parrot = { id: "E1", name: "party-parrot", createdBy: "U1" };
  // Just what drawing an emoji reads of a client: the list, and its pictures.
  const client = {
    // An emoji named 30 too, which a time must not show.
    store: createStore(() => ({
      customEmoji: { "party-parrot": parrot, "30": { id: "E2", name: "30", createdBy: "U1" } },
    })),
    emojiPictures: { peek: () => "blob:parrot", load: async () => "blob:parrot" },
  } as unknown as WorkspaceClient;
  const draw = (text: string) =>
    renderToStaticMarkup(
      <ClientContext.Provider value={client}>
        <Mrkdwn text={text} users={users} channels={channels} />
      </ClientContext.Provider>,
    );

  it("draws a known name as its picture, named :name:", () => {
    const html = draw("ship it :party-parrot:");
    expect(html).toContain('<img src="blob:parrot" alt=":party-parrot:"');
    expect(html).not.toContain("ship it :party-parrot:");
  });

  it("leaves a name inside code as text", () => {
    const html = draw("`:party-parrot:` and ```:party-parrot:```");
    expect(html).not.toContain("<img");
    expect(html.match(/:party-parrot:/g)).toHaveLength(2);
  });
});

describe("Mrkdwn with user groups (J13)", () => {
  const design = { id: "G1", handle: "design", name: "Design", description: "", memberIds: ["U1"] };
  const client = {
    store: createStore(() => ({ customEmoji: {}, userGroups: { G1: design } })),
  } as unknown as WorkspaceClient;
  const draw = (text: string, selfId?: ID) =>
    renderToStaticMarkup(
      <ClientContext.Provider value={client}>
        <Mrkdwn text={text} users={users} channels={channels} selfId={selfId} />
      </ClientContext.Provider>,
    );
  const chips = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)];

  it("draws a group by its handle now, whatever label it was sent with", () => {
    const html = draw("ask <!subteam^G1|@old-name> please");
    expect(chips(html).map((m) => m[1])).toEqual(["@design"]);
    expect(html).not.toContain("old-name");
    expect(html).not.toContain("subteam");
  });

  it("marks a group the reader is in as addressing them", () => {
    expect(chips(draw("ask <!subteam^G1|@design>", "U1"))[0]![0]).toContain("bg-copper/25");
    expect(chips(draw("ask <!subteam^G1|@design>", "U2"))[0]![0]).not.toContain("bg-copper/25");
  });
});
