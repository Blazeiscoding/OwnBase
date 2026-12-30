import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkspaceClient } from "@ownbase/client-core";
import { gifSearchFor } from "@ownbase/client-core/gifs";
import type { GifResult, GifSettings, GifsOn, User } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import { ConfirmProvider } from "../src/components/Confirm.js";
import { EmojiPicker } from "../src/components/EmojiPicker.js";
import { GifCommand } from "../src/components/GifCommand.js";
import { GifImage } from "../src/components/GifImage.js";
import { WorkspaceSettings } from "../src/components/WorkspaceSettings.js";
import type { Platform } from "../src/platform.js";
import { accessibilityProblems } from "./accessibility.js";

/**
 * GIFs in the app (K21): the settings, the emoji picker's GIFs tab, /gif's
 * preview with Shuffle, and a sent GIF in a message.
 */
const owner: User = {
  id: "U_SAM",
  handle: "sam",
  displayName: "Sam Rivera",
  role: "owner",
  canInvite: true,
  statusText: "",
  statusEmoji: "",
  isBot: false,
  deactivated: false,
  dndUntil: null,
  createdAt: 0,
};
const platform: Platform = {
  kind: "web",
  storage: { get: async () => null, set: async () => {} },
  notify: () => {},
};
const GIPHY_ON: GifsOn = {
  provider: "giphy",
  source: "GIPHY",
  searches: "device",
  loading: "direct",
  rating: "g",
};

const gif = (n: number, title = `cat ${n}`): GifResult => ({
  provider: "giphy",
  id: `g${n}`,
  title,
  url: `https://media1.giphy.com/media/g${n}/giphy.gif`,
  width: 480,
  height: 360,
  source: "GIPHY",
  preview: { url: `https://media1.giphy.com/media/g${n}/200w.gif`, width: 200, height: 150 },
});
const page = (from: number, count: number, next: string | null = null) => ({
  gifs: Array.from({ length: count }, (_, i) => gif(from + i)),
  next,
});

const clients: WorkspaceClient[] = [];
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  try {
    localStorage.clear();
  } catch {
    // Nothing kept.
  }
});

function workspace(gifs: GifsOn | null = GIPHY_ON) {
  const client = new WorkspaceClient("http://127.0.0.1:9", "test-token-not-a-credential");
  clients.push(client);
  client.store.setState({
    self: owner,
    users: { [owner.id]: owner },
    status: "online",
    workspaceName: "Rocket Team",
    gifs,
  });
  return client;
}

function within_(client: WorkspaceClient, children: React.ReactNode) {
  return render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
}

describe("Workspace settings, GIFs", () => {
  const kept: GifSettings = {
    provider: null,
    keys: { giphy: false, klipy: false, tenor: false },
    address: null,
    rating: "g",
    loading: "proxy",
    searches: "device",
  };

  async function open(settings = kept) {
    const client = workspace(null);
    vi.spyOn(gifSearchFor(client), "settings").mockResolvedValue(settings);
    const save = vi.spyOn(gifSearchFor(client), "save").mockImplementation(async (body) => ({
      ...settings,
      provider: body.provider,
      keys: { ...settings.keys, ...(body.provider && body.key ? { [body.provider]: true } : {}) },
      address: body.address ?? settings.address,
      rating: body.rating,
      loading: body.loading ?? settings.loading,
      searches: body.searches ?? settings.searches,
    }));
    within_(client, <WorkspaceSettings onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("tab", { name: "GIFs" }));
    await within(dialog).findByRole("radio", { name: /^Off/ });
    return { client, dialog, user, save };
  }

  it("is off to start, and says what GIPHY's terms mean before its key is given", async () => {
    const { dialog, user } = await open();
    expect(within(dialog).getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(within(dialog).queryByLabelText(/Key/)).toBeNull();
    await user.click(within(dialog).getByRole("radio", { name: /^GIPHY/ }));
    const where = within(dialog).getByRole("group", { name: "Where searches run" });
    expect(within(where).getByRole("radio", { name: /^Each person's app/ })).toBeChecked();
    expect(where).toHaveTextContent(
      "As GIPHY's terms require. Each app searches GIPHY and loads GIFs from it, so GIPHY sees each person's address. Members can see the key",
    );
    expect(within(dialog).queryByRole("group", { name: "How pictures load" })).toBeNull();
    expect(within(dialog).getByLabelText("Key from GIPHY")).toHaveAttribute("type", "password");
    expect(await accessibilityProblems(dialog)).toEqual([]);
  });

  it("tests a key from where searches will run, saying plainly whether it worked, then saves it", async () => {
    const { client, dialog, user, save } = await open();
    const test = vi
      .spyOn(gifSearchFor(client), "test")
      .mockResolvedValueOnce({
        ok: false,
        problem: "GIPHY refused the key. Check that you copied the whole key.",
      })
      .mockResolvedValueOnce({ ok: true, count: 24 });
    await user.click(within(dialog).getByRole("radio", { name: /^GIPHY/ }));
    await user.type(within(dialog).getByLabelText("Key from GIPHY"), "wrong");
    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "GIPHY refused the key. Check that you copied the whole key.",
    );
    expect(test).toHaveBeenLastCalledWith({
      provider: "giphy",
      key: "wrong",
      rating: "g",
      searches: "device",
    });

    await user.clear(within(dialog).getByLabelText("Key from GIPHY"));
    await user.type(within(dialog).getByLabelText("Key from GIPHY"), "right");
    await user.click(within(dialog).getByRole("radio", { name: /^PG-13/ }));
    await user.click(within(dialog).getByRole("button", { name: "Test" }));
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      'It works. A search for "hello" found 24 GIFs.',
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(save).toHaveBeenCalledWith({
      provider: "giphy",
      key: "right",
      rating: "pg-13",
      loading: "proxy",
      searches: "device",
    });
    // Saved: the key is not shown again, only that there is one.
    await waitFor(() => expect(within(dialog).getByLabelText("Key from GIPHY")).toHaveValue(""));
    expect(dialog).toHaveTextContent("A key is saved. Enter a new one only to replace it.");
  });
});

describe("the emoji picker's GIFs tab", () => {
  function picker(gifs: GifsOn | null = GIPHY_ON, withGif = true) {
    const client = workspace(gifs);
    const find = vi.spyOn(gifSearchFor(client), "find");
    const onGif = vi.fn();
    within_(
      client,
      // eslint-disable-next-line jsx-a11y/no-autofocus -- the picker as the composer opens it, into its search
      <EmojiPicker onPick={() => {}} autoFocus onGif={withGif ? onGif : undefined} />,
    );
    return { client, find, onGif, user: userEvent.setup() };
  }

  it("is not there while the workspace has GIFs off, or where a GIF cannot be sent", () => {
    picker(null);
    expect(screen.queryByRole("tab", { name: "GIFs" })).toBeNull();
    cleanup();
    picker(GIPHY_ON, false);
    expect(screen.queryByRole("tab", { name: "GIFs" })).toBeNull();
  });

  it("shows what is popular, then what is typed, and Enter sends the first", async () => {
    const { find, onGif, user } = picker();
    find.mockImplementation(async (words) =>
      words ? { gifs: [gif(7, "cat 7"), gif(8, "cat 8")], next: null } : page(1, 4),
    );
    await user.click(screen.getByRole("tab", { name: "GIFs" }));
    const search = await screen.findByRole("combobox", { name: "Search GIFs" });
    expect(search).toHaveFocus();
    // The provider is named as its terms ask.
    expect(search).toHaveAttribute("placeholder", "Search GIPHY");
    expect(screen.getByText("Powered by GIPHY")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(4));
    expect(find).toHaveBeenCalledWith("", undefined, expect.any(AbortSignal));

    await user.type(search, "cat");
    await waitFor(() => expect(screen.getAllByRole("option")[0]).toHaveAccessibleName("cat 7"));
    await user.keyboard("{Enter}");
    expect(onGif).toHaveBeenCalledWith({
      provider: "giphy",
      id: "g7",
      title: "cat 7",
      url: "https://media1.giphy.com/media/g7/giphy.gif",
      width: 480,
      height: 360,
    });
    expect(await accessibilityProblems(screen.getByRole("tablist").parentElement!)).toEqual([]);
  });

  it("fetches a result's picture only once its place is near view", async () => {
    const near = new Map<Element, () => void>();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly seen: (entries: { isIntersecting: boolean }[]) => void) {}
        observe(place: Element) {
          near.set(place, () => this.seen([{ isIntersecting: true }]));
        }
        disconnect() {}
      },
    );
    const { find, user } = picker();
    find.mockResolvedValue(page(1, 24));
    await user.click(screen.getByRole("tab", { name: "GIFs" }));
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(24));
    const pictures = () =>
      screen.getAllByRole("option").flatMap((o) => (o.querySelector("img") ? [o.ariaLabel] : []));
    expect(pictures()).toEqual([]);
    const ninth = screen.getByRole("option", { name: "cat 9" });
    act(() => [...near].find(([place]) => ninth.contains(place))![1]());
    expect(pictures()).toEqual(["cat 9"]);
  });
});

describe("/gif", () => {
  it("shows one GIF for the words, Shuffle shows the next, and Send sends the one shown", async () => {
    const client = workspace();
    vi.spyOn(gifSearchFor(client), "find").mockResolvedValue(page(1, 2));
    const sendGif = vi.fn(() => true);
    const onClose = vi.fn();
    within_(client, <GifCommand words="cat" send={sendGif} onClose={onClose} />);
    const panel = screen.getByRole("group", { name: 'GIF for "cat"' });
    expect(panel).toHaveTextContent("Only you can see this.");
    const send = await within(panel).findByRole("button", { name: "Send" });
    await waitFor(() => expect(send).toHaveFocus());
    expect(within(panel).getByRole("img", { name: "GIF: cat 1" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(panel).getByRole("button", { name: "Shuffle" }));
    expect(within(panel).getByRole("img", { name: "GIF: cat 2" })).toBeInTheDocument();
    await user.click(send);
    expect(sendGif).toHaveBeenCalledWith(expect.objectContaining({ id: "g2", title: "cat 2" }));
    expect(onClose).toHaveBeenLastCalledWith(true);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenLastCalledWith(false);
    expect(await accessibilityProblems(panel)).toEqual([]);
  });
});

describe("a GIF in a message", () => {
  const sent = { ...gif(1, "Dancing"), source: "GIPHY" };

  it("plays from the provider with its attribution", () => {
    within_(workspace(null), <GifImage gif={sent} messageId="M1" />);
    const image = screen.getByRole("img", { name: "GIF: Dancing" });
    // GIPHY's terms have its pictures load from its own servers.
    expect(image).toHaveAttribute("src", sent.url);
    expect(image).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(screen.getByText("via GIPHY")).toBeInTheDocument();
  });

  it("stands still for someone who asked for less motion, until they press Play", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    within_(workspace(null), <GifImage gif={sent} messageId="M1" />);
    expect(screen.queryByRole("img", { name: "GIF: Dancing" })?.tagName).toBe("CANVAS");
    const play = screen.getByRole("button", { name: "Play GIF: Dancing" });
    await act(async () => play.click());
    expect(screen.getByRole("img", { name: "GIF: Dancing" }).tagName).toBe("IMG");
    expect(screen.getByRole("button", { name: "Stop GIF: Dancing" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("comes through the server still once the workspace uses GIPHY, whose pictures load directly", async () => {
    const client = workspace(GIPHY_ON);
    const fetched = vi
      .spyOn(gifSearchFor(client), "messageGif")
      .mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
    const direct = vi.fn();
    vi.stubGlobal("fetch", direct);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:gif" }));
    const tenor = {
      ...sent,
      provider: "tenor" as const,
      url: "https://media.gifbox.example/1.gif",
      source: "Gifbox",
    };
    within_(client, <GifImage gif={tenor} messageId="M9" />);
    await waitFor(() => expect(fetched).toHaveBeenCalled());
    expect(direct).not.toHaveBeenCalled();
  });

  it("comes through the server, and never from GIPHY, once the workspace has its server search GIPHY", async () => {
    const client = workspace({ ...GIPHY_ON, searches: "server", loading: "proxy" });
    const fromMessage = vi
      .spyOn(gifSearchFor(client), "messageGif")
      .mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
    const fromResults = vi
      .spyOn(gifSearchFor(client), "media")
      .mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
    const direct = vi.fn();
    vi.stubGlobal("fetch", direct);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:gif" }));
    within_(client, <GifImage gif={sent} messageId="M1" />);
    await waitFor(() =>
      expect(screen.getByRole("img", { name: "GIF: Dancing" })).toHaveAttribute("src", "blob:gif"),
    );
    expect(fromMessage).toHaveBeenCalledWith("M1", expect.any(AbortSignal));
    // Its attribution stays GIPHY's.
    expect(screen.getByText("via GIPHY")).toBeInTheDocument();
    cleanup();

    // A search result, which has no message yet, comes through the server's picture proxy.
    within_(client, <GifImage gif={gif(2)} />);
    await waitFor(() =>
      expect(fromResults).toHaveBeenCalledWith(gif(2).url, expect.any(AbortSignal)),
    );
    expect(direct).not.toHaveBeenCalled();
  });
});
