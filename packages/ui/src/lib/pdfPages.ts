import {
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  PasswordException,
  PDFDataRangeTransport,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url&no-inline";
import type { ReadPiece } from "./filePieces.js";

// PDFs shown in place (item 20), drawn by PDF.js into a canvas on the page.
// Its own chunk, fetched the first time someone opens one.
//
// Nothing in a PDF runs here: PDF.js reads it in a worker, compiles no code
// from it (version 6 dropped eval altogether), runs none of its scripts (the
// scripting sandbox is not loaded), and draws only pixels: no text, link or
// form layer, so nothing in the file can reach the page or go anywhere.
GlobalWorkerOptions.workerSrc = workerUrl;

/** A PDF opened for drawing, one page at a time. */
export interface PdfPages {
  pageCount: number;
  /**
   * Draws page `n` (from 1) into `canvas`, `width` CSS pixels wide. A piece
   * that cannot be read is told to `onStall`; the page waits for `retry`, and
   * is still drawn if it did not need that piece.
   */
  draw(
    n: number,
    canvas: HTMLCanvasElement,
    width: number,
    onStall?: (error: unknown) => void,
  ): Promise<void>;
  /** Asks again for the pieces that could not be read. */
  retry(): void;
  close(): void;
}

/** A PDF read as its pages need it: its size, its first bytes, and how to read the rest. */
export interface PdfPieces {
  size: number;
  start: Uint8Array;
  read: ReadPiece;
}

/** Why a PDF could not be opened: locked by a password, unreadable, or a piece did not come (`cause`). */
export class PdfRefused extends Error {
  constructor(
    readonly reason: "locked" | "unreadable" | "unreached",
    cause?: unknown,
  ) {
    super(reason, { cause });
  }
}

/**
 * Hands PDF.js the pieces it asks for. PDF.js cannot be told that one failed,
 * so its request is left waiting until the piece is asked for again.
 */
class Pieces extends PDFDataRangeTransport {
  private failed: [begin: number, end: number][] = [];
  private closed = false;
  onFailure: ((error: unknown) => void) | null = null;

  constructor(private readonly pdf: PdfPieces) {
    super(pdf.size, pdf.start);
  }

  override requestDataRange(begin: number, end: number): void {
    this.pdf.read(begin, end - 1).then(
      (bytes) => {
        if (!this.closed) this.onDataRange(begin, bytes);
      },
      (error: unknown) => {
        if (this.closed) return;
        this.failed.push([begin, end]);
        this.onFailure?.(error);
      },
    );
  }

  retry(): void {
    for (const [begin, end] of this.failed.splice(0)) this.requestDataRange(begin, end);
  }

  /** Called by PDF.js too, as it closes: nothing listens for a piece any more. */
  override abort(): void {
    this.closed = true;
  }
}

/** Opens a PDF from all its bytes, or by reading pieces of it as pages need them. */
export async function openPdf(source: Uint8Array | PdfPieces): Promise<PdfPages> {
  const pieces = "read" in source ? new Pieces(source) : null;
  const loading = getDocument({
    // In pieces, nothing is read that no page has asked for.
    ...(pieces
      ? { range: pieces, disableAutoFetch: true, disableStream: true }
      : { data: source as Uint8Array }),
    enableXfa: false,
    stopAtErrors: false,
  });
  const destroy = () => {
    pieces?.abort();
    void loading.destroy();
  };
  let pdf: PDFDocumentProxy;
  try {
    pdf = await new Promise((resolve, reject) => {
      if (pieces) pieces.onFailure = (error) => reject(new PdfRefused("unreached", error));
      loading.promise.then(resolve, reject);
    });
  } catch (error) {
    destroy();
    if (error instanceof PdfRefused) throw error;
    throw new PdfRefused(error instanceof PasswordException ? "locked" : "unreadable");
  }
  if (pieces) pieces.onFailure = null;
  let drawing: RenderTask | null = null;
  /** The latest draw asked for; an older one still fetching its page gives way. */
  let latest = 0;
  /** The furthest page whose pieces have been asked for. */
  let furthest = 1;
  /** Reads page `n`'s pieces while the one before it is looked at, so turning to it does not wait. */
  const readAhead = async (n: number) => {
    if (n <= furthest || n > pdf.numPages) return;
    furthest = n;
    const page = await pdf.getPage(n);
    await page.getOperatorList();
    // The bytes stay in the worker; the page's decoded pictures need not wait here.
    page.cleanup();
  };
  return {
    pageCount: pdf.numPages,
    async draw(n, canvas, width, onStall) {
      const mine = ++latest;
      drawing?.cancel();
      if (pieces) {
        pieces.onFailure = (error) => onStall?.(error);
        // Read ahead for this page, perhaps, and failed then with nobody waiting.
        pieces.retry();
      }
      const page = await pdf.getPage(n);
      if (mine !== latest) return;
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const ratio = globalThis.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
      canvas.style.height = `${Math.floor(viewport.height / ratio)}px`;
      const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE });
      drawing = task;
      try {
        await task.promise;
      } finally {
        if (drawing === task) drawing = null;
        page.cleanup();
      }
      if (!pieces || mine !== latest) return;
      pieces.onFailure = null;
      readAhead(n + 1).catch(() => {});
    },
    retry: () => pieces?.retry(),
    close() {
      latest++;
      drawing?.cancel();
      destroy();
    },
  };
}
