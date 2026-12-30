import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { endpoints, type FileMeta } from "@ownbase/protocol";
import { useClient, usePlatform } from "../context.js";
import { formatBytes } from "../lib/format.js";
import {
  looksLikeText,
  PDF_PIECES_BYTES,
  PDF_WHOLE_BYTES,
  previewKindOf,
  streamsFrom,
  TEXT_PREVIEW_BYTES,
  TEXT_SHOW_ALL_BYTES,
  VIDEO_WHOLE_BYTES,
} from "../lib/filePreview.js";
import { PIECE_BYTES, pieceReader } from "../lib/filePieces.js";
import { fileError, iconFor, useFileDownload, useFileResource } from "./Attachments.js";
import { Icon } from "./Icon.js";
import type { PdfPages, PdfPieces, PdfRefused } from "../lib/pdfPages.js";

/**
 * A video, a text file or a PDF shown in place in a message (item 20), loaded
 * only when it is first shown. Whatever cannot be shown here is `fallback`,
 * the file's download card.
 */
export function FilePreview({ file, fallback }: { file: FileMeta; fallback: ReactNode }) {
  const kind = previewKindOf(file);
  if (kind === "video") return <VideoPreview file={file} fallback={fallback} />;
  if (kind === "text") return <TextPreview file={file} fallback={fallback} />;
  if (kind === "pdf") return <PdfPreview file={file} fallback={fallback} />;
  return fallback;
}

/** Whether this browser says it may play the type; QuickTime is tried, as most hold H.264. */
function mayPlay(mime: string): boolean {
  if (typeof document === "undefined") return false;
  const type = mime.split(";")[0]!.trim().toLowerCase();
  if (type === "video/quicktime") return true;
  return document.createElement("video").canPlayType(type) !== "";
}

/**
 * A video, played in place on request. Where the page may load it from the
 * server, as the desktop app's may from any workspace, it streams by a media
 * ticket, range by range; elsewhere one small enough is fetched whole, as a
 * picture is. One that will not play is its card.
 */
function VideoPreview({ file, fallback }: { file: FileMeta; fallback: ReactNode }) {
  const client = useClient();
  const { allowVideo } = usePlatform();
  /** Set once it turns out this video cannot be played by its address after all. */
  const [wholeOnly, setWholeOnly] = useState(false);
  const streams = !wholeOnly && (allowVideo !== undefined || streamsFrom(client.baseUrl));
  const playable = mayPlay(file.mime) && (streams || file.size <= VIDEO_WHOLE_BYTES);
  const [wanted, setWanted] = useState(false);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const whole = useFileResource(file.id, wanted && !streams && playable);
  const video = useRef<HTMLVideoElement>(null);
  // A player taken off the page goes on downloading until it is collected,
  // seconds later, so it is told to stop. Only once it is really off: React's
  // strict mode also detaches it and puts it back.
  const attach = useCallback((player: HTMLVideoElement | null) => {
    video.current = player;
    return () => {
      video.current = null;
      queueMicrotask(() => {
        if (!player || player.isConnected) return;
        player.removeAttribute("src");
        player.load();
      });
    };
  }, []);
  /** Where to carry on from when a ticket that ran out is replaced. */
  const resumeAt = useRef<number | null>(null);
  const renewed = useRef(false);

  const ticket = async () => {
    const issued = await client.mediaUrl(file.id);
    // A server from before media tickets has no such route, and says so with a
    // code of its own; a file that has gone is "file_not_found".
    if (typeof issued !== "string" && issued.code !== "not_found") {
      setStreamUrl(null);
      setFailure(fileError(issued));
      return;
    }
    const given = typeof issued === "string" ? issued : null;
    const url = given && allowVideo ? await allowVideo(given).catch(() => null) : given;
    setStreamUrl(url);
    if (!url) setWholeOnly(true);
  };

  // Taken away (deleted, or no longer readable): it stops, and asks again if played.
  useEffect(
    () =>
      client.files.onInvalidate((gone) => {
        if (gone !== file.id) return;
        setStreamUrl(null);
        setWanted(false);
      }),
    [client, file.id],
  );

  // One played by its address is not held by the cache, which is told to tell of it.
  useEffect(() => {
    if (wanted && streams) return client.files.follow(file.id);
  }, [client, file.id, wanted, streams]);

  if (!playable || broken)
    return (
      <div>
        {(broken || wholeOnly) && (
          <p role="status" className="mb-1 text-xs text-ink-dim">
            This video can't play here. Download it instead.
          </p>
        )}
        {fallback}
      </div>
    );

  const url = streams ? streamUrl : whole.url;
  const error = failure ?? (streams ? null : whole.error);
  if (!wanted || !url)
    return (
      <div className="w-[380px] max-w-full">
        <button
          onClick={() => {
            setFailure(null);
            setWanted(true);
            if (streams) void ticket();
            else if (whole.error) whole.retry();
          }}
          disabled={wanted && !error}
          aria-label={`Play video ${file.name}`}
          className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-edge bg-lifted text-ink-dim transition-colors hover:border-ink-faint/40"
        >
          <Icon name="film" size={24} />
          <span className="max-w-[90%] truncate text-sm font-medium text-ink">{file.name}</span>
          <span className="font-mono text-[11px] text-ink-faint">
            {wanted && !error ? "loading…" : formatBytes(file.size)}
          </span>
        </button>
        {error && (
          <p role="alert" className="mt-1 text-sm text-alert">
            {error}
          </p>
        )}
      </div>
    );

  return (
    <div className="w-[380px] max-w-full">
      {/* eslint-disable-next-line jsx-a11y/media-has-caption -- a video someone attached has no caption track to give */}
      <video
        ref={attach}
        src={url}
        controls
        autoPlay
        playsInline
        preload="metadata"
        aria-label={`Video ${file.name}`}
        className="max-h-[300px] w-full rounded-xl border border-edge bg-black"
        onPlaying={() => (renewed.current = false)}
        onLoadedMetadata={() => {
          if (resumeAt.current === null || !video.current) return;
          video.current.currentTime = resumeAt.current;
          resumeAt.current = null;
          void video.current.play().catch(() => {});
        }}
        onError={() => {
          // A ticket left unused too long has run out: ask once for another.
          if (streams && !renewed.current) {
            renewed.current = true;
            resumeAt.current = video.current?.currentTime ?? 0;
            void ticket();
          } else setBroken(true);
        }}
      />
      <DownloadLine file={file} />
    </div>
  );
}

/** A file's name and a button that saves it, under its preview. */
function DownloadLine({ file }: { file: FileMeta }) {
  const { save, saving, error } = useFileDownload(file);
  return (
    <div className="mt-1 flex min-w-0 items-center gap-2 text-xs text-ink-dim">
      <span className="min-w-0 truncate">{file.name}</span>
      <span className="shrink-0 font-mono text-ink-faint">{formatBytes(file.size)}</span>
      <button
        onClick={() => void save()}
        disabled={saving}
        aria-label={`Download ${file.name}`}
        className="ml-auto shrink-0 font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
      >
        {saving ? "Downloading…" : "Download"}
      </button>
      {error && (
        <span role="alert" className="text-alert">
          {error}
        </span>
      )}
    </div>
  );
}

type TextState =
  | { status: "loading" }
  | { status: "shown"; text: string; whole: boolean }
  | { status: "failed" };

/**
 * The start of a text file, as plain text in a box that scrolls: never read
 * as markup, whatever it holds. Fetched once it is near the screen.
 */
function TextPreview({ file, fallback }: { file: FileMeta; fallback: ReactNode }) {
  const client = useClient();
  const box = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const [all, setAll] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<TextState>({ status: "loading" });

  useEffect(() => {
    const element = box.current;
    if (!element || visible || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && setVisible(true),
      { rootMargin: "160px 0px", scrollMargin: "160px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    if (file.size === 0) return setState({ status: "shown", text: "", whole: true });
    const controller = new AbortController();
    const bytes = all ? file.size : Math.min(file.size, TEXT_PREVIEW_BYTES);
    const whole = bytes >= file.size;
    client.files
      .bytes(endpoints.file, file.id, { signal: controller.signal, range: [0, bytes - 1] })
      .then(async (blob) => {
        const read = new Uint8Array(await blob.arrayBuffer());
        if (controller.signal.aborted) return;
        if (!looksLikeText(read)) return setState({ status: "failed" });
        // Cut short, the last character may be cut in two: it is left off.
        const text = new TextDecoder().decode(read, { stream: !whole });
        setState({ status: "shown", text, whole });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "failed" });
      });
    // Taken away (deleted, or no longer readable): ask again, which says so.
    const stop = client.files.onInvalidate((gone) => {
      if (gone !== file.id) return;
      setState({ status: "loading" });
      setAttempt((n) => n + 1);
    });
    return () => {
      controller.abort();
      stop();
    };
  }, [client, file.id, file.size, visible, all, attempt]);

  if (state.status === "failed") return fallback;
  return (
    <figure ref={box} className="w-[560px] max-w-full rounded-xl border border-edge bg-raised">
      <figcaption className="flex min-w-0 items-center gap-2 border-b border-edge px-3 py-2">
        <Icon name={iconFor(file.mime, file.name)} size={16} />
        <TextCaption file={file} />
      </figcaption>
      {state.status === "loading" ? (
        <div aria-busy="true" className="h-[96px] px-3 py-2 font-mono text-xs text-ink-faint">
          loading…
        </div>
      ) : (
        <>
          <pre
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region takes a Tab stop so it can be scrolled from the keyboard
            tabIndex={0}
            className="max-h-[240px] overflow-auto whitespace-pre px-3 py-2 font-mono text-xs leading-relaxed"
          >
            {state.text}
          </pre>
          {!state.whole && (
            <div className="flex items-center gap-3 border-t border-edge px-3 py-1.5 text-xs text-ink-dim">
              <span>Showing the first {formatBytes(TEXT_PREVIEW_BYTES)}.</span>
              {file.size <= TEXT_SHOW_ALL_BYTES && (
                <button
                  onClick={() => setAll(true)}
                  className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
                >
                  Show all
                </button>
              )}
            </div>
          )}
        </>
      )}
    </figure>
  );
}

function TextCaption({ file }: { file: FileMeta }) {
  const { save, saving, error } = useFileDownload(file);
  return (
    <>
      <span className="min-w-0 truncate text-sm font-medium">{file.name}</span>
      <span className="shrink-0 font-mono text-[11px] text-ink-faint">
        {formatBytes(file.size)}
      </span>
      <button
        onClick={() => void save()}
        disabled={saving}
        aria-label={`Download ${file.name}`}
        className="ml-auto shrink-0 text-xs font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
      >
        {saving ? "Downloading…" : "Download"}
      </button>
      {error && (
        <span role="alert" className="text-xs text-alert">
          {error}
        </span>
      )}
    </>
  );
}

/** Whether these bytes start as a PDF does: "%PDF-" in its first kilobyte. */
function looksLikePdf(bytes: Uint8Array): boolean {
  return new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");
}

/** How wide a PDF's page is drawn, in CSS pixels; narrower where the message is. */
const PDF_WIDTH = 560;

type PdfState =
  | { status: "loading" }
  | { status: "open"; pages: PdfPages; page: number }
  | { status: "refused"; note: string };

/**
 * A PDF opened for `file` once it is wanted, and why it could not be. One
 * over 2 MB is read in pieces as its pages need them. Where its first piece
 * cannot be had as a piece (an older server, or something in front of it), it
 * is fetched whole, as a smaller one always is.
 */
function usePdf({ id, size }: FileMeta) {
  const client = useClient();
  const [wanted, setWanted] = useState(false);
  const [wholeOnly, setWholeOnly] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PdfState>({ status: "loading" });
  const inPieces = size > PDF_PIECES_BYTES && !wholeOnly;
  const whole = useFileResource(id, wanted && !inPieces);

  useEffect(() => {
    // Taken away while open: it shows as not yet loaded until asked for again.
    if (!wanted || (!inPieces && !whole.url))
      return setState((s) => (s.status === "open" ? { status: "loading" } : s));
    const stop = new AbortController();
    let opened: PdfPages | null = null;
    setState({ status: "loading" });
    const read = pieceReader(client, { id, size }, stop.signal);
    /** The whole file, or its first piece and a way to read the rest; null when it sends no pieces. */
    const source = async (): Promise<Uint8Array | PdfPieces | null> => {
      if (!inPieces) return new Uint8Array(await (await fetch(whole.url!)).arrayBuffer());
      const start = await read(0, PIECE_BYTES - 1).catch(() => null);
      return start && { size, start, read };
    };
    void (async () => {
      try {
        const from = await source();
        if (stop.signal.aborted) return;
        if (!from) return setWholeOnly(true);
        if (!looksLikePdf(from instanceof Uint8Array ? from : from.start))
          throw new Error("not a PDF");
        const { openPdf } = await import("../lib/pdfPages.js");
        opened = await openPdf(from);
        if (stop.signal.aborted) return opened.close();
        setState({ status: "open", pages: opened, page: 1 });
      } catch (error) {
        if (stop.signal.aborted) return;
        const { reason, cause } = error as Partial<PdfRefused>;
        if (reason === "unreached") {
          setFailure(fileError(cause));
          setWanted(false);
          return;
        }
        setState({
          status: "refused",
          note:
            reason === "locked"
              ? "This PDF has a password, so it can't be shown here. Download it instead."
              : "This PDF can't be shown here. Download it instead.",
        });
      }
    })();
    // Read in pieces it is not held by the cache, which is told to tell of it.
    // Taken away, it closes and asks the server again, which says why.
    const unfollow = inPieces ? client.files.follow(id) : null;
    const unhear = client.files.onInvalidate((gone) => {
      if (inPieces && gone === id) setAttempt((n) => n + 1);
    });
    return () => {
      stop.abort();
      opened?.close();
      unhear();
      unfollow?.();
    };
  }, [client, id, size, wanted, inPieces, whole.url, attempt]);

  const error = failure ?? whole.error;
  return {
    state,
    error,
    loading: wanted && !error,
    turn: (pages: PdfPages, page: number) => setState({ status: "open", pages, page }),
    ask: () => {
      setFailure(null);
      setWanted(true);
      if (!whole.error) return;
      // It may have been the line that failed, so a large one tries pieces again.
      if (wholeOnly) setWholeOnly(false);
      else whole.retry();
    },
  };
}

/** How long a page may take before it is said to be loading: most are drawn sooner. */
const PAGE_SLOW_MS = 200;

/**
 * A PDF, opened in place on request and drawn one page at a time by PDF.js
 * into a canvas (pdfPages.ts says why nothing in it can run). One too large,
 * locked or unreadable is its card.
 */
function PdfPreview({ file, fallback }: { file: FileMeta; fallback: ReactNode }) {
  const { state, error, loading, turn, ask } = usePdf(file);
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  /** What the page asked for is waiting on: more of the file, or, once a piece failed, Try again. */
  const [waiting, setWaiting] = useState<"loading" | { failure: string } | null>(null);

  const open = state.status === "open" ? state : null;
  useEffect(() => {
    if (!open || !canvas.current) return;
    let active = true;
    const width = Math.min(PDF_WIDTH, frame.current?.clientWidth || PDF_WIDTH);
    setWaiting(null);
    const slow = setTimeout(() => setWaiting("loading"), PAGE_SLOW_MS);
    const settle = (next: { failure: string } | null) => {
      if (!active) return;
      clearTimeout(slow);
      setWaiting(next);
    };
    open.pages
      .draw(open.page, canvas.current, width, (why) => settle({ failure: fileError(why) }))
      .catch(() => {})
      .finally(() => settle(null));
    return () => {
      active = false;
      clearTimeout(slow);
    };
  }, [open]);

  if (file.size > PDF_WHOLE_BYTES || state.status === "refused")
    return (
      <div>
        {state.status === "refused" && (
          <p role="status" className="mb-1 text-xs text-ink-dim">
            {state.note}
          </p>
        )}
        {fallback}
      </div>
    );

  if (!open)
    return (
      <div className="w-[380px] max-w-full">
        <button
          onClick={ask}
          disabled={loading}
          aria-label={`Show PDF ${file.name}`}
          className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-edge bg-lifted text-ink-dim transition-colors hover:border-ink-faint/40"
        >
          <Icon name="fileText" size={24} />
          <span className="max-w-[90%] truncate text-sm font-medium text-ink">{file.name}</span>
          <span className="font-mono text-[11px] text-ink-faint">
            {loading ? "loading…" : formatBytes(file.size)}
          </span>
        </button>
        {error && (
          <p role="alert" className="mt-1 text-sm text-alert">
            {error}
          </p>
        )}
      </div>
    );

  const { pages, page } = open;
  return (
    <figure ref={frame} className="w-[560px] max-w-full">
      <div className="relative">
        <div
          aria-busy={waiting === "loading"}
          className="max-h-[480px] overflow-auto rounded-xl border border-edge bg-white"
        >
          {/* Out of sight while it may still hold the page before. */}
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Page ${page} of ${file.name}`}
            className={waiting ? "invisible" : ""}
          />
        </div>
        {/* A PDF's page is white in every theme, so this is dark in every theme. */}
        <p
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-neutral-600"
        >
          {waiting === "loading" && `Loading page ${page}…`}
        </p>
      </div>
      {waiting && waiting !== "loading" && (
        <p role="alert" className="mt-1 text-sm text-alert">
          {waiting.failure}{" "}
          <button
            onClick={() => {
              setWaiting("loading");
              pages.retry();
            }}
            className="font-medium text-ink underline decoration-ink-faint/60 hover:decoration-ink"
          >
            Try again
          </button>
        </p>
      )}
      <figcaption className="mt-1 flex items-center gap-2 text-xs text-ink-dim">
        <button
          onClick={() => turn(pages, page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className="rounded px-1.5 py-0.5 font-medium text-ink disabled:text-ink-faint"
        >
          <Icon name="chevronLeft" size={14} />
        </button>
        <span>
          Page {page} of {pages.pageCount}
        </span>
        <button
          onClick={() => turn(pages, page + 1)}
          disabled={page >= pages.pageCount}
          aria-label="Next page"
          className="rounded px-1.5 py-0.5 font-medium text-ink disabled:text-ink-faint"
        >
          <Icon name="chevronRight" size={14} />
        </button>
      </figcaption>
      <DownloadLine file={file} />
    </figure>
  );
}
