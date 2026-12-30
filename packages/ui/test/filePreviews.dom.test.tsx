import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import { endpoints, type FileMeta } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageAttachments } from "../src/components/Attachments.js";
import { previewKindOf, streamsFrom } from "../src/lib/filePreview.js";
import { accessibilityProblems } from "./accessibility.js";
import { render } from "./render.js";

const pdf = vi.hoisted(() => ({
  openPdf: vi.fn(),
  draw: vi.fn(),
  retry: vi.fn(),
  close: vi.fn(),
}));
// PDF.js itself needs a real canvas and worker; what is drawn is its own concern.
vi.mock("../src/lib/pdfPages.js", () => ({ openPdf: pdf.openPdf }));

/**
 * Videos, text files and PDFs in a message (item 20): which are shown in
 * place, that text is only ever text, and that anything that cannot be shown
 * is its download card.
 */
const meta = (id: string, name: string, mime: string, size = 2048): FileMeta => ({
  id,
  name,
  mime,
  size,
  width: null,
  height: null,
});

const clients: WorkspaceClient[] = [];
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation((type) =>
    type === "video/mp4" || type === "video/webm" ? "maybe" : "",
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockReturnValue(undefined);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.destroy();
  vi.restoreAllMocks();
});

/** Draws `files` in a message; `ready` stands in for the server before anything asks it. */
function shown(
  files: FileMeta[],
  ready: (client: WorkspaceClient) => void = () => {},
  server = "http://127.0.0.1:9",
  /** What the desktop app adds to a browser's platform. */
  desktop: Partial<Platform> = {},
) {
  const client = new WorkspaceClient(server, "test-token-not-a-credential");
  clients.push(client);
  ready(client);
  const platform: Platform = {
    kind: "web",
    storage: { get: async () => null, set: async () => {} },
    notify: () => {},
    ...desktop,
  };
  render(
    <PlatformContext.Provider value={platform}>
      <ClientContext.Provider value={client}>
        <main>
          <MessageAttachments files={files} onOpenImage={vi.fn()} />
        </main>
      </ClientContext.Provider>
    </PlatformContext.Provider>,
  );
  return { client, user: userEvent.setup() };
}

describe("which files are shown in place", () => {
  it("plays videos and shows text, and never a page or drawing", () => {
    expect(previewKindOf(meta("1", "clip.mp4", "video/mp4"))).toBe("video");
    expect(previewKindOf(meta("1", "clip.webm", "video/webm; codecs=vp9"))).toBe("video");
    expect(previewKindOf(meta("1", "notes.txt", "text/plain"))).toBe("text");
    expect(previewKindOf(meta("1", "data.json", "application/json"))).toBe("text");
    expect(previewKindOf(meta("1", "main.ts", "application/octet-stream"))).toBe("text");
    expect(previewKindOf(meta("1", "main.py", ""))).toBe("text");
    expect(previewKindOf(meta("1", "brief.pdf", "application/pdf"))).toBe("pdf");
    expect(previewKindOf(meta("1", "brief.pdf", "application/octet-stream"))).toBe("pdf");
    for (const never of [
      meta("1", "page.html", "text/html"),
      meta("1", "page.txt", "text/html; charset=utf-8"),
      meta("1", "page.html", "text/plain"),
      meta("1", "logo.svg", "image/svg+xml"),
      meta("1", "logo.svg", "application/octet-stream"),
      meta("1", "page.xhtml", "application/xhtml+xml"),
      meta("1", "brief.pdf", "text/html"),
      meta("1", "stream.ts", "video/mp2t"),
      meta("1", "film.avi", "video/x-msvideo"),
      meta("1", "app.exe", "application/octet-stream"),
    ])
      expect(previewKindOf(never), never.name).toBeNull();
  });

  it("streams only from the page's own origin", () => {
    expect(streamsFrom(location.origin)).toBe(true);
    expect(streamsFrom("http://127.0.0.1:9")).toBe(false);
  });
});

/** The id of the file a request for bytes is for. */
const asked = (input: unknown) => (input as { params: { id: string } }).params.id;

describe("a text file", () => {
  const part = (id: string, first: number, last: number) =>
    [
      endpoints.file,
      { params: { id } },
      { signal: expect.any(AbortSignal), range: [first, last] },
    ] as const;
  it("shows its start as text, never as markup", async () => {
    const words = '<b>bold</b><script>alert("x")</script><img src=x onerror=alert(1)>';
    let start!: ReturnType<typeof vi.fn>;
    shown([meta("F_T", "notes.txt", "text/plain", 60)], (client) => {
      start = vi.spyOn(client.api, "callBytes").mockResolvedValue(new Blob([words])) as never;
    });
    const block = await screen.findByText(words, { selector: "pre" });
    expect(block.textContent).toBe(words);
    expect(block.children).toHaveLength(0);
    expect(document.querySelector("script, b, img")).toBeNull();
    expect(start).toHaveBeenCalledWith(...part("F_T", 0, 59));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    expect(screen.getByRole("button", { name: "Download notes.txt" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("shows the first 64 KB of a long one, and all of it on asking", async () => {
    let start!: ReturnType<typeof vi.fn>;
    const { user } = shown([meta("F_LOG", "server.log", "text/plain", 200_000)], (client) => {
      start = vi
        .spyOn(client.api, "callBytes")
        .mockImplementation(
          async (...[, , opts]) => new Blob([opts?.range?.[1] === 199_999 ? "all" : "first"]),
        ) as never;
    });
    await screen.findByText("first", { selector: "pre" });
    expect(start).toHaveBeenCalledWith(...part("F_LOG", 0, 64 * 1024 - 1));
    expect(screen.getByText(/Showing the first 64/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    await screen.findByText("all", { selector: "pre" });
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it("offers only the download for one over a megabyte", async () => {
    shown([meta("F_BIG", "dump.csv", "text/csv", 5_000_000)], (client) => {
      vi.spyOn(client.api, "callBytes").mockResolvedValue(new Blob(["a,b"]));
    });
    await screen.findByText("a,b", { selector: "pre" });
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download dump.csv" })).toBeInTheDocument();
  });

  it("is its download card when it is not text after all, or cannot be read", async () => {
    shown(
      [meta("F_BIN", "data.txt", "text/plain"), meta("F_GONE", "gone.txt", "text/plain")],
      (client) => {
        vi.spyOn(client.api, "callBytes").mockImplementation(async (...[, input]) => {
          if (asked(input) === "F_GONE") throw new Error("404");
          return new Blob([new Uint8Array([0x50, 0, 0x4b])]);
        });
      },
    );
    // The card says the file's size where the preview's line would say "Download".
    await waitFor(() => expect(document.querySelector("figure")).toBeNull());
    expect(screen.getByRole("button", { name: "Download data.txt" })).toHaveTextContent("2.0 KB");
    expect(screen.getByRole("button", { name: "Download gone.txt" })).toHaveTextContent("2.0 KB");
    expect(document.querySelector("pre")).toBeNull();
  });
});

describe("a video", () => {
  it("streams by a media ticket where the page may load it", async () => {
    const { client, user } = shown(
      [meta("F_V", "clip.mp4", "video/mp4")],
      undefined,
      location.origin,
    );
    const ticketed = `${location.origin}/api/files/F_V?media=${"a".repeat(64)}`;
    const media = vi.spyOn(client, "mediaUrl").mockResolvedValue(ticketed);
    const whole = vi.spyOn(client.files, "get");
    await user.click(await screen.findByRole("button", { name: "Play video clip.mp4" }));
    const video = await screen.findByLabelText("Video clip.mp4");
    expect(video.tagName).toBe("VIDEO");
    expect(video.getAttribute("src")).toBe(ticketed);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(video).toHaveAttribute("controls");
    expect(media).toHaveBeenCalledTimes(1);
    expect(whole).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Download clip.mp4" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("asks for a new ticket once when one runs out, then gives up", async () => {
    const { client, user } = shown(
      [meta("F_V", "clip.mp4", "video/mp4")],
      undefined,
      location.origin,
    );
    const media = vi
      .spyOn(client, "mediaUrl")
      .mockResolvedValueOnce(`${location.origin}/api/files/F_V?media=${"a".repeat(64)}`)
      .mockResolvedValueOnce(`${location.origin}/api/files/F_V?media=${"b".repeat(64)}`);
    await user.click(await screen.findByRole("button", { name: "Play video clip.mp4" }));
    const video = await screen.findByLabelText("Video clip.mp4");
    video.dispatchEvent(new Event("error"));
    await waitFor(() => expect(video.getAttribute("src")).toContain("b".repeat(64)));
    expect(media).toHaveBeenCalledTimes(2);
    video.dispatchEvent(new Event("error"));
    expect(
      await screen.findByText("This video can't play here. Download it instead."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download clip.mp4" })).toBeInTheDocument();
  });

  it("is fetched whole where it cannot stream, when small enough", async () => {
    const { client, user } = shown([meta("F_V", "clip.webm", "video/webm")], (c) => {
      vi.spyOn(c.files, "get").mockResolvedValue("blob:clip");
      vi.spyOn(c.files, "peek").mockImplementation((id) =>
        id === "F_V" ? "blob:clip" : undefined,
      );
    });
    const media = vi.spyOn(client, "mediaUrl");
    await user.click(await screen.findByRole("button", { name: "Play video clip.webm" }));
    const video = await screen.findByLabelText("Video clip.webm");
    expect(video.getAttribute("src")).toBe("blob:clip");
    expect(media).not.toHaveBeenCalled();
  });

  describe("in the desktop app", () => {
    const issued = `http://127.0.0.1:9/api/files/F_V?media=${"a".repeat(64)}`;
    /** Pressed, with the server answering the request for an address with `answer`. */
    async function pressed(size: number, answer: string | ApiError, allowVideo = vi.fn(allow)) {
      const { client, user } = shown(
        [meta("F_V", "clip.mp4", "video/mp4", size)],
        (c) => {
          vi.spyOn(c, "mediaUrl").mockResolvedValue(answer);
          vi.spyOn(c.files, "get").mockResolvedValue("blob:clip");
          vi.spyOn(c.files, "peek").mockReturnValue("blob:clip");
        },
        undefined,
        { kind: "desktop", allowVideo },
      );
      await user.click(await screen.findByRole("button", { name: "Play video clip.mp4" }));
      return { client, allowVideo };
    }
    const allow = async (url: string) => url;
    const MB = 1024 * 1024;

    it("streams from any workspace, of any size, by an address the app allowed", async () => {
      const { client, allowVideo } = await pressed(200 * MB, issued);
      const video = await screen.findByLabelText("Video clip.mp4");
      expect(video.getAttribute("src")).toBe(issued);
      expect(allowVideo).toHaveBeenCalledExactlyOnceWith(issued);
      expect(client.files.get).not.toHaveBeenCalled();

      // Taken away while it plays: it stops, and can be asked for again.
      act(() => client.files.invalidateAll());
      expect(screen.queryByLabelText("Video clip.mp4")).toBeNull();
      // Off the page a player would go on downloading, unless it is told to stop.
      await waitFor(() => expect(video).not.toHaveAttribute("src"));
      expect(vi.mocked(HTMLMediaElement.prototype.load).mock.contexts).toEqual([video]);
      expect(screen.getByRole("button", { name: "Play video clip.mp4" })).toBeEnabled();
    });

    it("is fetched whole from a server too old to give an address, or its card over 48 MB", async () => {
      const old = new ApiError(404, "not_found");
      const { allowVideo } = await pressed(40 * MB, old);
      const video = await screen.findByLabelText("Video clip.mp4");
      expect(video.getAttribute("src")).toBe("blob:clip");
      expect(allowVideo).not.toHaveBeenCalled();
      cleanup();

      const { client } = await pressed(60 * MB, old);
      await screen.findByText("This video can't play here. Download it instead.");
      expect(screen.getByRole("button", { name: "Download clip.mp4" })).toBeInTheDocument();
      expect(client.files.get).not.toHaveBeenCalled();
    });

    it("is fetched whole when the app will not allow its address", async () => {
      const refuse = vi.fn(async (): Promise<string> => {
        throw new Error("Invalid video URL");
      });
      await pressed(40 * MB, issued, refuse);
      const video = await screen.findByLabelText("Video clip.mp4");
      expect(video.getAttribute("src")).toBe("blob:clip");
    });

    it("says a file that has gone is gone, and fetches nothing", async () => {
      const { client } = await pressed(40 * MB, new ApiError(404, "file_not_found"));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "This file is gone, or you no longer have access to it.",
      );
      expect(client.files.get).not.toHaveBeenCalled();
    });
  });

  it("is its download card when it cannot play here", async () => {
    shown([
      meta("F_OGG", "clip.ogv", "video/ogg"),
      meta("F_BIG", "film.mp4", "video/mp4", 200 * 1024 * 1024),
    ]);
    const cards = await screen.findAllByRole("button", { name: /^Download / });
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Download clip.ogv",
      "Download film.mp4",
    ]);
    expect(screen.queryByRole("button", { name: /^Play video/ })).toBeNull();
    expect(within(document.body).queryByLabelText(/^Video /)).toBeNull();
  });
});

describe("a PDF", () => {
  const MB = 1024 * 1024;
  const drawn = [expect.any(Number), expect.any(Function)] as const;
  const pdfBytes = () => new Response(new TextEncoder().encode("%PDF-1.7\n%rest"));
  /** A PDF fetched whole as `blob:brief`, holding what `body` gives. */
  function pdfShown(files: FileMeta[], body: () => Response = pdfBytes) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => body());
    return shown(files, (c) => {
      vi.spyOn(c.files, "get").mockResolvedValue("blob:brief");
      vi.spyOn(c.files, "peek").mockReturnValue("blob:brief");
    });
  }
  beforeEach(() => {
    pdf.draw.mockReset().mockResolvedValue(undefined);
    pdf.retry.mockReset();
    pdf.close.mockReset();
    pdf.openPdf.mockReset().mockResolvedValue({ pageCount: 3, ...pdf });
  });

  it("opens on asking, a page at a time", async () => {
    const { client, user } = pdfShown([meta("F_P", "brief.pdf", "application/pdf", 2 * MB)]);
    const whole = vi.mocked(client.files.get);
    const part = vi.spyOn(client.api, "callBytes");
    expect(whole).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Show PDF brief.pdf" }));
    const page = await screen.findByRole("img", { name: "Page 1 of brief.pdf" });
    expect(page.tagName).toBe("CANVAS");
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    await waitFor(() => expect(pdf.draw).toHaveBeenCalledWith(1, page, ...drawn));
    expect(whole).toHaveBeenCalledWith("F_P");
    expect(part).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    await waitFor(() => expect(pdf.draw).toHaveBeenLastCalledWith(2, page, ...drawn));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Download brief.pdf" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("says so and is its card when it has a password", async () => {
    pdf.openPdf.mockRejectedValue(Object.assign(new Error("locked"), { reason: "locked" }));
    const { user } = pdfShown([meta("F_P", "locked.pdf", "application/pdf")]);
    await user.click(await screen.findByRole("button", { name: "Show PDF locked.pdf" }));
    expect(
      await screen.findByText(
        "This PDF has a password, so it can't be shown here. Download it instead.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download locked.pdf" })).toHaveTextContent("2.0 KB");
  });

  it("is never given to PDF.js when it does not start as a PDF", async () => {
    const { user } = pdfShown(
      [meta("F_P", "fake.pdf", "application/octet-stream")],
      () => new Response("<html><script>alert(1)</script></html>"),
    );
    await user.click(await screen.findByRole("button", { name: "Show PDF fake.pdf" }));
    expect(
      await screen.findByText("This PDF can't be shown here. Download it instead."),
    ).toBeInTheDocument();
    expect(pdf.openPdf).not.toHaveBeenCalled();
  });

  describe("over 2 MB", () => {
    const scan = meta("F_S", "scan.pdf", "application/pdf", 20 * MB);
    /** Pressed, with `answer` in place of the server for each piece asked for. */
    async function pressed(answer: (signal: AbortSignal) => Promise<Blob> = async () => start()) {
      const { client, user } = pdfShown([scan]);
      const part = vi
        .spyOn(client.api, "callBytes")
        .mockImplementation((...[, , opts]) => answer(opts!.signal!));
      const show = () => user.click(screen.getByRole("button", { name: "Show PDF scan.pdf" }));
      await screen.findByRole("button", { name: "Show PDF scan.pdf" });
      await show();
      return { client, user, part, show, whole: vi.mocked(client.files.get) };
    }
    const start = (says = "%PDF-1.7") => {
      const bytes = new Uint8Array(64 * 1024);
      bytes.set(new TextEncoder().encode(says));
      return new Blob([bytes]);
    };

    it("opens from its first piece, and is never fetched whole", async () => {
      const { part, whole } = await pressed();
      await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      expect(pdf.openPdf).toHaveBeenCalledExactlyOnceWith({
        size: 20 * MB,
        start: expect.objectContaining({ length: 64 * 1024 }),
        read: expect.any(Function),
      });
      expect(part.mock.calls.map(([, input, opts]) => [input, opts?.range])).toEqual([
        [{ params: { id: "F_S" } }, [0, 64 * 1024 - 1]],
      ]);
      expect(whole).not.toHaveBeenCalled();
    });

    it("is fetched whole from a server that sends no pieces", async () => {
      const { part, whole } = await pressed(async () => {
        throw new ApiError(200, "http_error");
      });
      await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      expect(part).toHaveBeenCalledOnce();
      expect(whole).toHaveBeenCalledExactlyOnceWith("F_S");
      expect(pdf.openPdf).toHaveBeenCalledExactlyOnceWith(expect.any(Uint8Array));
    });

    it("is never given to PDF.js when its first piece is not a PDF's", async () => {
      const { whole } = await pressed(async () => start("<html>"));
      await screen.findByText("This PDF can't be shown here. Download it instead.");
      expect(pdf.openPdf).not.toHaveBeenCalled();
      expect(whole).not.toHaveBeenCalled();
    });

    it("says why it did not open when a piece does not come, and opens on asking again", async () => {
      const unreached = { reason: "unreached", cause: new TypeError("offline") };
      pdf.openPdf.mockRejectedValueOnce(Object.assign(new Error(), unreached));
      const { show } = await pressed();
      expect(await screen.findByRole("alert")).toHaveTextContent(/Check your connection/);
      await show();
      await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("says a page is loading, and offers to try again when a piece of it does not come", async () => {
      const { user } = await pressed();
      const page = await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      await waitFor(() => expect(pdf.draw).toHaveBeenCalledOnce());
      // Drawn at once, it never says so, and page 2 takes its time.
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      let finish!: () => void;
      pdf.draw.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      await user.click(screen.getByRole("button", { name: "Next page" }));
      expect(await screen.findByText("Loading page 2…")).toBeInTheDocument();
      // The page before is not passed off as this one.
      expect(page).toHaveClass("invisible");

      act(() => void pdf.draw.mock.lastCall![3](new TypeError("offline")));
      expect(screen.getByRole("alert")).toHaveTextContent(/Check your connection/);
      expect(screen.queryByText("Loading page 2…")).toBeNull();
      expect(await accessibilityProblems()).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(pdf.retry).toHaveBeenCalledOnce();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("Loading page 2…")).toBeInTheDocument();
      await act(async () => finish());
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      expect(page).not.toHaveClass("invisible");
    });

    it("closes when it is taken away while open, says it is gone, and opens if it is back", async () => {
      let gone = false;
      const { client, part, show, whole } = await pressed(async () => {
        if (gone) throw new ApiError(404, "file_not_found");
        return start();
      });
      await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      gone = true;
      vi.mocked(client.files.peek).mockReturnValue(undefined);
      whole.mockRejectedValue(new ApiError(404, "file_not_found"));
      act(() => client.files.invalidateAll());
      expect(screen.queryByRole("img", { name: "Page 1 of scan.pdf" })).toBeNull();
      expect(pdf.close).toHaveBeenCalledOnce();
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "This file is gone, or you no longer have access to it.",
      );
      gone = false;
      await show();
      await screen.findByRole("img", { name: "Page 1 of scan.pdf" });
      // In pieces again: the whole file was asked for only while the pieces were refused.
      expect(part).toHaveBeenCalledTimes(3);
      expect(whole).toHaveBeenCalledOnce();
    });

    it("stops reading when it leaves the page, and closes if it opens after that", async () => {
      let opens!: (pages: unknown) => void;
      pdf.openPdf.mockReturnValue(new Promise((resolve) => (opens = resolve)));
      const signals: AbortSignal[] = [];
      await pressed(async (signal) => {
        signals.push(signal);
        return start();
      });
      await waitFor(() => expect(pdf.openPdf).toHaveBeenCalledOnce());
      // A piece on its way as the message goes.
      const late = expect(
        pdf.openPdf.mock.calls[0]![0].read(MB, MB + 65535),
      ).resolves.toBeInstanceOf(Uint8Array);
      cleanup();
      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      await late;
      opens({ pageCount: 3, ...pdf });
      await waitFor(() => expect(pdf.close).toHaveBeenCalledOnce());
      expect(pdf.draw).not.toHaveBeenCalled();
    });
  });

  it("is only its card when too large to open in place", async () => {
    pdfShown([meta("F_P", "scan.pdf", "application/pdf", 40 * 1024 * 1024)]);
    expect(await screen.findByRole("button", { name: "Download scan.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Show PDF/ })).toBeNull();
  });
});
