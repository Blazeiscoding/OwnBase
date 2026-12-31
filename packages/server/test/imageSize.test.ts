import { describe, expect, it } from "vitest";
import { imageSize } from "../src/imageSize.js";

/**
 * A JPEG's size as it shows: phones store a portrait photo as a landscape
 * frame with an EXIF orientation that turns it, and browsers draw it turned.
 * These headers are built by hand: SOI, an APP1 EXIF segment in either byte
 * order, and a frame header of 4032 by 3024.
 */
const SOI = [0xff, 0xd8];

/** An APP1 EXIF segment whose first directory holds `entries` (tag, type, value). */
function exif(order: "II" | "MM", entries: [tag: number, type: number, value: number][]): number[] {
  const u16 = (n: number) => (order === "II" ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) =>
    order === "II"
      ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24]
      : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const tiff = [
    ...[...order].map((c) => c.charCodeAt(0)),
    ...u16(42),
    ...u32(8),
    ...u16(entries.length),
    // A SHORT's value sits in the first two of its four value bytes.
    ...entries.flatMap(([tag, type, value]) => [
      ...u16(tag),
      ...u16(type),
      ...u32(1),
      ...u16(value),
      0,
      0,
    ]),
    ...u32(0),
  ];
  const body = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const length = body.length + 2;
  return [0xff, 0xe1, length >> 8, length & 0xff, ...body];
}

/** A baseline frame header (SOF0) of `width` by `height`. */
function frame(width: number, height: number): number[] {
  return [
    ...[0xff, 0xc0, 0x00, 0x11, 0x08],
    ...[height >> 8, height & 0xff, width >> 8, width & 0xff],
    ...[0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01],
  ];
}

const jpeg = (...segments: number[][]) => Buffer.from([...SOI, ...segments.flat()]);

/** A comment segment (COM), as an APP1 that is not EXIF would be skipped. */
const comment = (text: string) => {
  const bytes = [...Buffer.from(text, "latin1")];
  return [0xff, 0xfe, (bytes.length + 2) >> 8, (bytes.length + 2) & 0xff, ...bytes];
};

describe("a JPEG's size", () => {
  for (const order of ["II", "MM"] as const) {
    it(`keeps the frame's sides when EXIF (${order}) says it is upright`, () => {
      expect(imageSize(jpeg(exif(order, [[0x0112, 3, 1]]), frame(4032, 3024)))).toEqual({
        width: 4032,
        height: 3024,
      });
    });

    it(`swaps them for a photo EXIF (${order}) turns a quarter`, () => {
      expect(
        imageSize(
          jpeg(
            exif(order, [
              [0x010f, 3, 0],
              [0x0112, 3, 6],
            ]),
            frame(4032, 3024),
          ),
        ),
      ).toEqual({ width: 3024, height: 4032 });
    });
  }

  it("swaps them for each turn of 5 to 8, and for no other orientation", () => {
    const shown = (orientation: number) =>
      imageSize(jpeg(exif("MM", [[0x0112, 3, orientation]]), frame(40, 30)));
    for (const turned of [5, 6, 7, 8]) expect(shown(turned)).toEqual({ width: 30, height: 40 });
    for (const upright of [0, 1, 2, 3, 4, 9])
      expect(shown(upright)).toEqual({ width: 40, height: 30 });
  });

  it("keeps the frame's sides with no EXIF, or an orientation it cannot read", () => {
    expect(imageSize(jpeg(comment("made by hand"), frame(40, 30)))).toEqual({
      width: 40,
      height: 30,
    });
    // Not a SHORT, as the standard has it.
    expect(imageSize(jpeg(exif("II", [[0x0112, 4, 6]]), frame(40, 30)))).toEqual({
      width: 40,
      height: 30,
    });
    // A directory said to hold more entries than the segment has: reading stops at its end.
    const cut = exif("II", [[0x010f, 3, 0]]);
    cut[19] = 0xff;
    expect(imageSize(jpeg(cut, frame(40, 30)))).toEqual({ width: 40, height: 30 });
    // A directory said to start past the segment.
    const far = exif("MM", [[0x0112, 3, 6]]);
    far.splice(14, 4, 0x7f, 0xff, 0xff, 0xff);
    expect(imageSize(jpeg(far, frame(40, 30)))).toEqual({ width: 40, height: 30 });
  });
});
