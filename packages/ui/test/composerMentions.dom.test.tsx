import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { render } from "./render.js";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import type { Channel, Message, User } from "@ownbase/protocol";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Composer } from "../src/components/Composer.js";
import { MessageEditor } from "../src/components/MessageEditor.js";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { QUEUED } from "./sendAnswers.js";

/**
 * A message box shows mentions as names, while what it sends, saves and
 * keeps as a draft names them by id, as the server's mentions go by.
 */
const person = (id: string, handle: string, displayName: string): User => ({
  id,
  handle,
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

const sam = person("U_SAM", "sam", "Sam Rivera");
const sadia = person("U_SADIA", "sadia", "Sadia Khan");
// Another Sadia Khan: the same name, somebody else.
const sadia2 = person("U_SADIA2", "skhan", "Sadia Khan");
const kai = person("U_KAI", "kai", "Kai");

const design: Channel = {
  id: "C_DESIGN",
  type: "public",
  name: "design",
  topic: "",
  description: "",
  creatorId: sam.id,
  archived: false,
  createdAt: 0,
  memberIds: [sam.id, sadia.id, sadia2.id, kai.id],
};

const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};

function workspace(drafts: Record<string, string> = {}) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  client.store.setState({
    self: sam,
    users: Object.fromEntries([sam, sadia, sadia2, kai].map((u) => [u.id, u])),
    channels: { [design.id]: design },
    drafts,
    status: "online",
  });
  const send = vi.spyOn(client, "send").mockReturnValue(QUEUED);
  return { client, send };
}

async function renderComposer(drafts?: Record<string, string>) {
  const { client, send } = workspace(drafts);
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <Composer channelId={design.id} placeholder="Message #design" />
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  const box = screen.getByRole("textbox", { name: "Message #design" }) as HTMLTextAreaElement;
  await waitFor(() => expect(box).toBeEnabled());
  return { box, client, send, user: userEvent.setup() };
}

/** The mentions drawn as tags behind a box, by what each says. */
const tags = () => [...document.querySelectorAll(".mention-tag")].map((tag) => tag.textContent);

/** What was sent last. */
const sent = (send: ReturnType<typeof workspace>["send"]) => send.mock.lastCall?.[1];

/** Undo or Redo as the browser does it: the old characters, said to be history. */
function history(box: HTMLTextAreaElement, value: string, inputType: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(box, value);
  box.setSelectionRange(value.length, value.length);
  fireEvent(box, new InputEvent("input", { bubbles: true, inputType }));
}

// The suggestion lists arrive as their own chunk, fetched once something is
// typed. Fetched cold under a full run's load, it could land after the typing
// a test reads the list behind; here it is in hand before any test types.
beforeAll(() => import("../src/components/SuggestionChoices.js"));

describe("a mention in the composer", () => {
  it("shows @here when @here is chosen, and sends <!here>", async () => {
    const { box, send, user } = await renderComposer();
    await user.type(box, "Lunch @he");
    await user.keyboard("{Tab}");
    expect(box).toHaveValue("Lunch @here ");
    expect(box.selectionStart).toBe("Lunch @here ".length);
    await user.type(box, "now{Enter}");
    expect(sent(send)).toBe("Lunch <!here> now");
  });

  it("takes the next key straight after a mention finished among other words", async () => {
    // A fast typist's next key lands between the rewrite and anything that
    // waits a frame to put the caret back, so it must be back at once.
    const { box, send, user } = await renderComposer();
    await user.type(box, "hi  there");
    await user.type(box, "@ka", { initialSelectionStart: 3, initialSelectionEnd: 3 });
    await user.keyboard("{Tab}x");
    expect(box).toHaveValue("hi @Kai x there");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(`hi <@${kai.id}> x there`);
  });

  it("sends the person chosen, not another with the same name", async () => {
    const { box, send, user } = await renderComposer();
    await user.type(box, "@sadia");
    await user.click(screen.getByRole("option", { name: /@skhan/ }));
    expect(box).toHaveValue("@Sadia Khan ");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(`<@${sadia2.id}>`);
  });

  it("keeps sending the person chosen after they change their name", async () => {
    const { box, client, send, user } = await renderComposer();
    await user.type(box, "@sam");
    await user.keyboard("{Tab}");
    act(() =>
      client.store.setState((s) => ({
        users: { ...s.users, [sam.id]: { ...sam, displayName: "Sam R." } },
      })),
    );
    expect(box).toHaveValue("@Sam R. ");
    await user.type(box, "{Enter}");
    expect(sent(send)).toBe(`<@${sam.id}>`);
  });

  it("restores a saved draft's mentions as names, keeping the draft as it was", async () => {
    const draft = `<@${sadia.id}> and <!channel> in <#${design.id}>, ask <@U_GONE>`;
    const { box, client, send, user } = await renderComposer({ [design.id]: draft });
    expect(box).toHaveValue("@Sadia Khan and @channel in #design, ask @unknown");
    expect(client.state.drafts[design.id]).toBe(draft);
    await user.click(box);
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(draft);
  });

  it("takes a whole mention with one Backspace, and Undo brings the mention back", async () => {
    const { box, client, send, user } = await renderComposer();
    await user.type(box, "hi @sad");
    await user.keyboard("{Tab}{Backspace}{Backspace}");
    expect(box).toHaveValue("hi ");
    await waitFor(() => expect(client.state.drafts[design.id]).toBe("hi "));
    history(box, "hi @Sadia Khan", "historyUndo");
    expect(box).toHaveValue("hi @Sadia Khan");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(`hi <@${sadia.id}>`);
  });

  it("turns a mention whose name is edited into the words left, mentioning nobody", async () => {
    const { box, send, user } = await renderComposer();
    await user.type(box, "@sad");
    await user.keyboard("{Tab}");
    box.setSelectionRange(6, 6);
    await user.keyboard("{Backspace}");
    expect(box).toHaveValue("@Sadi Khan ");
    // "@Sadi" is being typed again, so the suggestions open; they are declined.
    expect(screen.getByRole("listbox", { name: "Mentions" })).toBeVisible();
    await user.keyboard("{Escape}{Enter}");
    expect(sent(send)).toBe("@Sadi Khan");
  });

  it("never makes a pasted name a mention", async () => {
    const { box, send, user } = await renderComposer();
    await user.click(box);
    await user.paste("@Sadia Khan and @here now");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe("@Sadia Khan and @here now");
  });

  it("formats a selected mention around its token, keeping it a mention", async () => {
    const { box, send, user } = await renderComposer();
    await user.type(box, "ask @sad");
    await user.keyboard("{Tab}");
    box.setSelectionRange(4, 15);
    await user.keyboard("{Control>}b{/Control}");
    expect(box).toHaveValue("ask *@Sadia Khan* ");
    expect([box.selectionStart, box.selectionEnd]).toEqual([5, 16]);
    await user.keyboard("{End}{Enter}");
    expect(sent(send)).toBe(`ask *<@${sadia.id}>*`);
  });

  it("draws each mention chosen as a tag under its name, and nothing else", async () => {
    const { box, user } = await renderComposer();
    await user.type(box, "ask @sad");
    await user.keyboard("{Tab}");
    await user.type(box, "and @he");
    await user.keyboard("{Tab}");
    // A name typed or pasted is words, not a person tagged.
    await user.paste("or @Kai?");
    expect(box).toHaveValue("ask @Sadia Khan and @here or @Kai?");
    expect(tags()).toEqual(["@Sadia Khan", "@here"]);
    // The layer holds the box's words, unread by a screen reader, which reads the box.
    const layer = document.querySelector(".mention-tag")!.parentElement!;
    expect(layer).toHaveAttribute("aria-hidden", "true");
    expect(layer.textContent).toBe(`${box.value}\u200b`);

    box.setSelectionRange(15, 15);
    await user.keyboard("{Backspace}");
    expect(tags()).toEqual(["@here"]);
  });

  it("lays its tags out as the box lays out its words, and scrolls with it", async () => {
    const { box, user } = await renderComposer();
    // A touchscreen writes at 16 px; the tags follow whatever the box uses.
    box.style.fontSize = "16px";
    box.style.paddingLeft = "17px";
    await user.type(box, "@sad");
    await user.keyboard("{Tab}");
    const layer = document.querySelector(".mention-tag")!.parentElement!;
    expect(layer.style.fontSize).toBe("16px");
    expect(layer.style.paddingLeft).toBe("17px");
    box.scrollTop = 40;
    fireEvent.scroll(box);
    expect(layer.scrollTop).toBe(40);
  });

  it("draws no layer at all while nobody is mentioned", async () => {
    const { box, user } = await renderComposer();
    await user.type(box, "Just words, @nobody here");
    expect(document.querySelector(".mention-tag")).toBeNull();
    expect(box.previousElementSibling).toBeNull();
  });

  it("does not offer a mention again for one already made", async () => {
    const { box, send, user } = await renderComposer();
    await user.type(box, "@ka");
    await user.keyboard("{Tab}{Backspace}");
    // The caret is after "@Kai", which reads like a mention being typed.
    expect(box).toHaveValue("@Kai");
    expect(screen.queryByRole("listbox", { name: "Mentions" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(`<@${kai.id}>`);
  });
});

describe("a channel named after #", () => {
  const designReview: Channel = { ...design, id: "C_REVIEW", name: "design-review", topic: "" };
  const uxDesign: Channel = { ...design, id: "C_UX", name: "ux-design", topic: "" };
  const archived: Channel = { ...design, id: "C_OLD", name: "design-old", archived: true };
  const dm: Channel = { ...design, id: "D_SAM", type: "dm", name: "design-dm" };

  it("offers open channels, best match first, and sends the channel's id", async () => {
    const { box, client, send, user } = await renderComposer();
    act(() =>
      client.store.setState({
        channels: Object.fromEntries(
          [design, uxDesign, designReview, archived, dm].map((c) => [c.id, c]),
        ),
        memberships: { [design.id]: 0 },
      }),
    );
    await user.type(box, "See #des");
    const list = screen.getByRole("listbox", { name: "Channels" });
    // Whole name first, then a name starting so (one not joined says so), then a word inside.
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      expect.stringMatching(/^design$/),
      expect.stringMatching(/^design-reviewNot joined/),
      expect.stringMatching(/^ux-designNot joined/),
    ]);
    await user.keyboard("{ArrowDown}{Tab}");
    expect(box).toHaveValue("See #design-review ");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe(`See <#${designReview.id}>`);
  });

  it("leaves # alone in code and where no channel matches", async () => {
    const { box, user } = await renderComposer();
    await user.type(box, "issue #42");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.clear(box);
    await user.type(box, "`#des");
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("a mention in a message being edited", () => {
  const message = {
    id: "M1",
    channelId: design.id,
    userId: sam.id,
    text: `Ship it <@${sadia.id}> <!here>`,
    seq: 1,
    createdAt: 0,
    editedAt: null,
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    reactions: [],
    files: [],
    pinned: false,
    previews: [],
  } as unknown as Message;

  function renderEditor() {
    const { client } = workspace();
    const edit = vi
      .spyOn(client.api, "editMessage")
      .mockImplementation(async (_id, text) => ({ message: { ...message, text } }));
    const view = render(
      <PlatformContext.Provider value={platform}>
        <ClientContext.Provider value={client}>
          <MessageEditor message={message} onClose={() => {}} />
        </ClientContext.Provider>
      </PlatformContext.Provider>,
    );
    const rerender = (next: Message) =>
      view.rerender(
        <PlatformContext.Provider value={platform}>
          <ClientContext.Provider value={client}>
            <MessageEditor message={next} onClose={() => {}} />
          </ClientContext.Provider>
        </PlatformContext.Provider>,
      );
    const box = screen.getByRole("textbox", { name: "Edit message" }) as HTMLTextAreaElement;
    return { client, edit, box, rerender };
  }

  it("shows names, and saves ids with the edit", async () => {
    const user = userEvent.setup();
    const { client, edit, box } = renderEditor();
    expect(box).toHaveValue("Ship it @Sadia Khan @here");
    await user.type(box, " today");
    expect(JSON.parse(client.state.drafts[`${design.id}:edit:M1`]!)).toEqual({
      text: `Ship it <@${sadia.id}> <!here> today`,
      base: message.text,
    });
    await user.keyboard("{Enter}");
    expect(edit).toHaveBeenCalledWith("M1", `Ship it <@${sadia.id}> <!here> today`, message.text);
  });

  it("finishes a name typed while editing, as the composer does", async () => {
    const user = userEvent.setup();
    const { edit, box } = renderEditor();
    await user.type(box, " and @ka");
    const list = screen.getByRole("listbox", { name: "Mentions" });
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    // Tab takes the name; the list closes, so Enter saves.
    await user.keyboard("{Tab}");
    expect(box).toHaveValue("Ship it @Sadia Khan @here and @Kai ");
    await user.keyboard("{Enter}");
    expect(edit).toHaveBeenCalledWith(
      "M1",
      `Ship it <@${sadia.id}> <!here> and <@${kai.id}>`,
      message.text,
    );
  });

  it("draws its mentions as tags too", () => {
    renderEditor();
    expect(tags()).toEqual(["@Sadia Khan", "@here"]);
  });

  it("shows the message as changed elsewhere with names too", async () => {
    const user = userEvent.setup();
    const { box, rerender } = renderEditor();
    await user.type(box, "!");
    rerender({ ...message, text: `Ship it Monday <@${sadia.id}>` });
    expect(screen.getByRole("blockquote", { name: "Current message" })).toHaveTextContent(
      "Ship it Monday @Sadia Khan",
    );
  });
});

describe("a custom emoji in the composer (J12)", () => {
  it("is offered after a colon and two letters, and sent as its :name:", async () => {
    const { box, client, send, user } = await renderComposer();
    act(() =>
      client.store.setState({
        customEmoji: { "party-parrot": { id: "E1", name: "party-parrot", createdBy: sam.id } },
      }),
    );
    await user.type(box, "ship it :pa");
    const option = screen.getByRole("option", { name: /:party-parrot:/ });
    expect(option).toBeInTheDocument();
    await user.keyboard("{Tab}");
    expect(box).toHaveValue("ship it :party-parrot: ");
    await user.keyboard("{Enter}");
    expect(sent(send)).toBe("ship it :party-parrot:");
  });
});

describe("a person's title in the mention list (K27)", () => {
  it("shows beside their handle, muted, and tells two people of one name apart", async () => {
    const { box, client, user } = await renderComposer();
    client.store.setState((s) => ({
      users: { ...s.users, [sadia2.id]: { ...sadia2, title: "Head of research" } },
    }));
    await user.type(box, "@sadia");
    const titled = screen.getByRole("option", { name: /@skhan/ });
    const title = within(titled).getByText("Head of research");
    expect(title).toHaveAttribute("dir", "auto");
    expect(title).toHaveClass("truncate", "text-ink-faint");
    expect(within(screen.getByRole("option", { name: /@sadia/ })).queryByText(/Head/)).toBeNull();
  });
});
