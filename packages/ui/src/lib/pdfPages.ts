import {
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  PasswordException,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url&no-inline";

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
  /** Draws page `n` (from 1) into `canvas`, `width` CSS pixels wide. */
  draw(n: number, canvas: HTMLCanvasElement, width: number): Promise<void>;
  close(): void;
}

/** Why a PDF could not be opened: locked by a password, or unreadable. */
class PdfRefused extends Error {
  constructor(readonly reason: "locked" | "unreadable") {
    super(reason);
  }
}

export async function openPdf(data: Uint8Array): Promise<PdfPages> {
  const loading = getDocument({
    data,
    enableXfa: false,
    stopAtErrors: false,
  });
  let pdf: PDFDocumentProxy;
  try {
    pdf = await loading.promise;
  } catch (error) {
    void loading.destroy();
    throw new PdfRefused(error instanceof PasswordException ? "locked" : "unreadable");
  }
  let drawing: RenderTask | null = null;
  /** The latest draw asked for; an older one still fetching its page gives way. */
  let latest = 0;
  return {
    pageCount: pdf.numPages,
    async draw(n, canvas, width) {
      const mine = ++latest;
      drawing?.cancel();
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
    },
    close() {
      latest++;
      drawing?.cancel();
      void loading.destroy();
    },
  };
}
