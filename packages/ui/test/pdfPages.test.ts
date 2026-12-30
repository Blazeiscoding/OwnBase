import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfPieces } from "../src/lib/pdfPages.js";

/**
 * PDF.js as far as a PDF read in pieces needs it: a document that asks for one
 * piece to open, and for `piecesOf` page n's before page n draws. The real one
 * runs in the browser tests.
 */
const pdfjs = vi.hoisted(() => ({
  options: {} as Record<string, unknown>,
  destroyed: 0,
  arrived: [] as number[],
  cleaned: [] as number[],
}));
vi.mock("pdfjs-dist", () => {
  class PDFDataRangeTransport {
    waiting = new Map<number, () => void>();
    constructor(
      readonly length: number,
      readonly initialData: Uint8Array,
    ) {}
    requestDataRange(_begin: number, _end: number) {}
    abort() {}
    onDataRange(begin: number) {
      const arrived = this.waiting.get(begin);
      if (!arrived) throw new Error("nobody asked for this piece");
      this.waiting.delete(begin);
      pdfjs.arrived.push(begin);
      arrived();
    }
    /** As PDF.js does: each piece asked for once, whoever wants it. */
    asked = new Map<number, Promise<void>>();
    piece(begin: number) {
      if (!this.asked.has(begin))
        this.asked.set(
          begin,
          new Promise((resolve) => {
            this.waiting.set(begin, resolve);
            this.requestDataRange(begin, begin + 10);
          }),
        );
      return this.asked.get(begin)!;
    }
  }
  class PasswordException extends Error {}
  const getDocument = (options: { range?: PDFDataRangeTransport; data?: Uint8Array }) => {
    pdfjs.options = options;
    const bytes = (n: number) => options.range?.piece(n) ?? Promise.resolve();
    const document = {
      numPages: 5,
      getPage: async (n: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 100 }),
        render: () => ({ promise: bytes(n * 100), cancel: () => {} }),
        getOperatorList: () => bytes(n * 100),
        cleanup: () => pdfjs.cleaned.push(n),
      }),
    };
    return {
      promise: bytes(0).then(() => {
        if (options.data?.[0] === 0) throw new PasswordException();
        return document;
      }),
      destroy: async () => void pdfjs.destroyed++,
    };
  };
  return {
    AnnotationMode: { ENABLE: 1 },
    GlobalWorkerOptions: {},
    PasswordException,
    PDFDataRangeTransport,
    getDocument,
  };
});
const { openPdf } = await import("../src/lib/pdfPages.js");

/** Pieces answered when the test says: `answer(100)` sends page 1's, or fails it. */
function pieces() {
  const asked: number[] = [];
  const answers = new Map<number, (error?: Error) => void>();
  const source: PdfPieces = {
    size: 5_000_000,
    start: new Uint8Array(4),
    read: (first, last) =>
      new Promise((resolve, reject) => {
        asked.push(first);
        answers.set(first, (error) =>
          error ? reject(error) : resolve(new Uint8Array(last - first + 1)),
        );
      }),
  };
  const answer = async (first: number, error?: Error) => {
    answers.get(first)!(error);
    await settled();
  };
  return { source, asked, answer };
}
const settled = () => new Promise((resolve) => setTimeout(resolve));
const canvas = () => ({ style: {} }) as HTMLCanvasElement;
const offline = new TypeError("offline");

beforeEach(() => {
  Object.assign(pdfjs, { options: {}, destroyed: 0, arrived: [], cleaned: [] });
});

describe("a PDF read in pieces", () => {
  /** Open, with its first page drawn and the second read ahead. */
  async function opened() {
    const from = pieces();
    const opening = openPdf(from.source);
    await from.answer(0);
    const pdf = await opening;
    const first = pdf.draw(1, canvas(), 560);
    await settled();
    await from.answer(100);
    await first;
    await settled();
    expect(from.asked).toEqual([0, 100, 200]);
    return { ...from, pdf };
  }

  it("fetches nothing no page has asked for, and only the next page ahead", async () => {
    const { pdf, asked, answer } = await opened();
    expect(pdfjs.options).toMatchObject({ disableAutoFetch: true, disableStream: true });
    await answer(200);
    // Its decoded pictures are let go until it is turned to.
    expect(pdfjs.cleaned).toEqual([1, 2]);
    await pdf.draw(2, canvas(), 560);
    await settled();
    expect(asked).toEqual([0, 100, 200, 300]);
    // Back again: nothing more is wanted.
    await pdf.draw(1, canvas(), 560);
    await settled();
    expect(asked).toEqual([0, 100, 200, 300]);
  });

  it("reads ahead only from where someone leafing quickly stops", async () => {
    const { pdf, asked, answer } = await opened();
    void pdf.draw(2, canvas(), 560);
    await settled();
    void pdf.draw(3, canvas(), 560);
    const last = pdf.draw(4, canvas(), 560);
    await settled();
    // Page 3 was gone past before it was asked for, and page 2 before it was drawn.
    expect(asked).toEqual([0, 100, 200, 400]);
    await answer(200);
    expect(asked).toHaveLength(4);
    await answer(400);
    await last;
    await settled();
    expect(asked).toEqual([0, 100, 200, 400, 500]);
  });

  it("says why a page is stuck, and draws it once its piece is asked for again", async () => {
    const { pdf, asked, answer } = await opened();
    // Failed while nobody waited for it: turning to its page asks again.
    await answer(200, offline);
    const stalled = vi.fn();
    const drawn = vi.fn();
    void pdf.draw(2, canvas(), 560, stalled).then(drawn);
    await settled();
    expect(asked).toEqual([0, 100, 200, 200]);
    expect(stalled).not.toHaveBeenCalled();
    await answer(200, offline);
    expect(stalled).toHaveBeenCalledExactlyOnceWith(offline);
    expect(drawn).not.toHaveBeenCalled();
    pdf.retry();
    await answer(200);
    expect(drawn).toHaveBeenCalledOnce();
    expect(asked).toEqual([0, 100, 200, 200, 200, 300]);
  });

  it("is refused, and let go, when a piece needed to open it does not come", async () => {
    const { source, answer } = pieces();
    const opening = expect(openPdf(source)).rejects.toMatchObject({
      reason: "unreached",
      cause: offline,
    });
    await answer(0, offline);
    await opening;
    expect(pdfjs.destroyed).toBe(1);
  });

  it("gives PDF.js nothing that arrives after it is closed", async () => {
    const { pdf, answer } = await opened();
    pdf.close();
    expect(pdfjs.destroyed).toBe(1);
    await answer(200);
    expect(pdfjs.arrived).toEqual([0, 100]);
  });
});

it("a PDF given whole is read ahead of nothing, and one with a password is refused as locked", async () => {
  const pdf = await openPdf(new Uint8Array([37]));
  await pdf.draw(1, canvas(), 560);
  await settled();
  expect(pdfjs.options).not.toHaveProperty("range");
  expect(pdfjs.cleaned).toEqual([1]);
  await expect(openPdf(new Uint8Array([0]))).rejects.toMatchObject({ reason: "locked" });
});
