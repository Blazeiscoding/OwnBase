import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, WorkspaceClient } from "@ownbase/client-core";
import type { FileMeta } from "@ownbase/protocol";
import { ClientContext, PlatformContext } from "../src/context.js";
import type { Platform } from "../src/platform.js";
import { MessageAttachments } from "../src/components/Attachments.js";
import { previewKindOf, streamsFrom } from "../src/lib/filePreview.js";
import { accessibilityProblems } from "./accessibility.js";
import { render } from "./render.js";

const pdf = vi.hoisted(() => ({
  openPdf: vi.fn(),
  draw: vi.fn(),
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

describe("a text file", () => {
  it("shows its start as text, never as markup", async () => {
    const words = '<b>bold</b><script>alert("x")</script><img src=x onerror=alert(1)>';
    let start!: ReturnType<typeof vi.fn>;
    shown([meta("F_T", "notes.txt", "text/plain", 60)], (client) => {
      start = vi.spyOn(client, "fileStart").mockResolvedValue(new Blob([words])) as never;
    });
    const block = await screen.findByText(words, { selector: "pre" });
    expect(block.textContent).toBe(words);
    expect(block.children).toHaveLength(0);
    expect(document.querySelector("script, b, img")).toBeNull();
    expect(start).toHaveBeenCalledWith("F_T", 60, expect.any(AbortSignal));
    expect(screen.queryByText(/Showing the first/)).toBeNull();
    expect(screen.getByRole("button", { name: "Download notes.txt" })).toBeInTheDocument();
    expect(await accessibilityProblems()).toEqual([]);
  });

  it("shows the first 64 KB of a long one, and all of it on asking", async () => {
    let start!: ReturnType<typeof vi.fn>;
    const { user } = shown([meta("F_LOG", "server.log", "text/plain", 200_000)], (client) => {
      start = vi
        .spyOn(client, "fileStart")
        .mockImplementation(
          async (_id, bytes) => new Blob([bytes === 200_000 ? "all" : "first"]),
        ) as never;
    });
    await screen.findByText("first", { selector: "pre" });
    expect(start).toHaveBeenCalledWith("F_LOG", 64 * 1024, expect.any(AbortSignal));
    expect(screen.getByText(/Showing the first 64/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show all" }));
    await screen.findByText("all", { selector: "pre" });
    expect(screen.queryByText(/Showing the first/)).toBeNull();
  });

  it("offers only the download for one over a megabyte", async () => {
    shown([meta("F_BIG", "dump.csv", "text/csv", 5_000_000)], (client) => {
      vi.spyOn(client, "fileStart").mockResolvedValue(new Blob(["a,b"]));
    });
    await screen.findByText("a,b", { selector: "pre" });
    expect(screen.queryByRole("button", { name: "Show all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download dump.csv" })).toBeInTheDocument();
  });

  it("is its download card when it is not text after all, or cannot be read", async () => {
    shown(
      [meta("F_BIN", "data.txt", "text/plain"), meta("F_GONE", "gone.txt", "text/plain")],
      (client) => {
        vi.spyOn(client, "fileStart").mockImplementation(async (id) => {
          if (id === "F_GONE") throw new Error("404");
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
    pdf.close.mockReset();
    pdf.openPdf.mockReset().mockResolvedValue({ pageCount: 3, draw: pdf.draw, close: pdf.close });
  });

  it("opens on asking, a page at a time", async () => {
    const { client, user } = pdfShown([meta("F_P", "brief.pdf", "application/pdf")]);
    const whole = vi.mocked(client.files.get);
    expect(whole).not.toHaveBeenCalled();
    await user.click(await screen.findByRole("button", { name: "Show PDF brief.pdf" }));
    const page = await screen.findByRole("img", { name: "Page 1 of brief.pdf" });
    expect(page.tagName).toBe("CANVAS");
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    await waitFor(() => expect(pdf.draw).toHaveBeenCalledWith(1, page, expect.any(Number)));
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    await waitFor(() => expect(pdf.draw).toHaveBeenLastCalledWith(2, page, expect.any(Number)));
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

  it("is only its card when too large to fetch whole", async () => {
    pdfShown([meta("F_P", "scan.pdf", "application/pdf", 40 * 1024 * 1024)]);
    expect(await screen.findByRole("button", { name: "Download scan.pdf" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Show PDF/ })).toBeNull();
  });
});
