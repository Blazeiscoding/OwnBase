import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { crc32 } from "node:zlib";
import type { WorkspaceServer } from "../src/server.js";
import {
  bytesInMemory,
  clearXmpLocation,
  locatedFormatOf,
  removeLocation,
} from "../src/files/photoLocation.js";
import { imageSize } from "../src/imageSize.js";
import * as harness from "./harness.js";
import { removeDir, startServer, tempDir } from "./harness.js";

/**
 * A photo's location goes before it is stored (item 23 of round 6). Every
 * picture here is built by hand: an EXIF block with an orientation, a camera
 * make and a GPS directory that puts the photo at 51°30′N 0°7′W, and XMP
 * that says the same as an attribute and as elements.
 */

type Order = "II" | "MM";

/** A TIFF structure (EXIF): IFD0 with orientation 6, a make and a GPS link; the GPS directory. */
function tiff(order: Order, gps = true): Buffer {
  const le = order === "II";
  const out = Buffer.alloc(200);
  const u16 = (at: number, n: number) => (le ? out.writeUInt16LE(n, at) : out.writeUInt16BE(n, at));
  const u32 = (at: number, n: number) => (le ? out.writeUInt32LE(n, at) : out.writeUInt32BE(n, at));
  out.write(order, 0, "latin1");
  u16(2, 42);
  u32(4, 8);
  // IFD0 at 8: three entries, then no next directory.
  const entries: [tag: number, type: number, count: number, value: number][] = [
    [0x010f, 2, 8, 50], // Make, "TestCam" and its zero, out of line at 50
    [0x0112, 3, 1, 6], // Orientation: turned a quarter
    ...(gps ? [[0x8825, 4, 1, 60] as [number, number, number, number]] : []),
  ];
  u16(8, entries.length);
  entries.forEach(([tag, type, count, value], i) => {
    const at = 10 + i * 12;
    u16(at, tag);
    u16(at + 2, type);
    u32(at + 4, count);
    if (type === 3) u16(at + 8, value);
    else u32(at + 8, value);
  });
  u32(10 + entries.length * 12, 0);
  out.write("TestCam\0", 50, "latin1");
  if (gps) {
    // GPS directory at 60: N, 51/1 30/1 0/1, W, 0/1 7/1 0/1.
    u16(60, 4);
    const gpsEntries: [number, number, number, number][] = [
      [0x0001, 2, 2, 0x4e], // GPSLatitudeRef "N", in place
      [0x0002, 5, 3, 120], // GPSLatitude, three rationals at 120
      [0x0003, 2, 2, 0x57], // GPSLongitudeRef "W"
      [0x0004, 5, 3, 144], // GPSLongitude at 144
    ];
    gpsEntries.forEach(([tag, type, count, value], i) => {
      const at = 62 + i * 12;
      u16(at, tag);
      u16(at + 2, type);
      u32(at + 4, count);
      if (type === 2) out[at + 8] = value;
      else u32(at + 8, value);
    });
    u32(62 + 4 * 12, 0);
    [51, 1, 30, 1, 0, 1].forEach((n, i) => u32(120 + i * 4, n));
    [0, 1, 7, 1, 0, 1].forEach((n, i) => u32(144 + i * 4, n));
  }
  return out;
}

/** What a reader finds in a TIFF structure: its orientation, make and GPS entries. */
function readTiff(buf: Buffer, at = 0) {
  const le = buf.toString("latin1", at, at + 2) === "II";
  const u16 = (p: number) => (le ? buf.readUInt16LE(at + p) : buf.readUInt16BE(at + p));
  const u32 = (p: number) => (le ? buf.readUInt32LE(at + p) : buf.readUInt32BE(at + p));
  const ifd = u32(4);
  let orientation: number | null = null;
  let make: string | null = null;
  let gpsEntries = 0;
  for (let i = 0; i < u16(ifd); i++) {
    const e = ifd + 2 + i * 12;
    if (u16(e) === 0x0112) orientation = u16(e + 8);
    if (u16(e) === 0x010f) make = buf.toString("latin1", at + u32(e + 8), at + u32(e + 8) + 7);
    if (u16(e) === 0x8825) gpsEntries = u16(u32(e + 8));
  }
  return { orientation, make, gpsEntries };
}

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/"
 tiff:Orientation="6" exif:GPSLatitude="51,30.0N" exif:GPSLongitude='0,7.0W'>
<exif:GPSAltitude>35/1</exif:GPSAltitude><exif:GPSVersionID><rdf:Seq><rdf:li>2.2.0.0</rdf:li></rdf:Seq></exif:GPSVersionID>
<tiff:Make>TestCam</tiff:Make></rdf:Description></rdf:RDF></x:xmpmeta>`;

/** Whether XMP text still says where. */
const placeIn = (text: string) => /GPS|51,30|0,7\.0W|35\/1/.test(text);

const segment = (marker: number, body: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
};
const SOF0 = Buffer.from([
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x1e, 0x00, 0x28, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01,
  0x03, 0x11, 0x01,
]);
/** Stand-in picture data: a scan header, some bytes and the end. */
const SCAN = Buffer.from([0xff, 0xda, 0x00, 0x02, 1, 2, 3, 4, 5, 0xff, 0xd9]);

function jpeg(order: Order, extra: Buffer[] = []): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff(order)])),
    segment(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${XMP}`, "latin1")),
    ...extra,
    SOF0,
    SCAN,
  ]);
}

/** Where the TIFF header after the first "Exif" heading starts. */
const exifIn = (file: Buffer) => {
  const at = [file.indexOf("Exif\0\0II", 0, "latin1"), file.indexOf("Exif\0\0MM", 0, "latin1")]
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0]!;
  return at + 6;
};

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(Buffer.from(type, "latin1"))));
  return Buffer.concat([head, data, crc]);
}

function png(order: Order): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(40, 0);
  ihdr.writeUInt32BE(30, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("eXIf", tiff(order)),
    pngChunk("iTXt", Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${XMP}`, "latin1")),
    pngChunk("IDAT", Buffer.from([1, 2, 3, 4])),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Every chunk of a PNG with a checksum that does not match it. */
function badChecksums(file: Buffer): string[] {
  const bad: string[] = [];
  for (let at = 8; at + 12 <= file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString("latin1", at + 4, at + 8);
    const data = file.subarray(at + 8, at + 8 + length);
    if (file.readUInt32BE(at + 8 + length) !== crc32(data, crc32(Buffer.from(type, "latin1"))))
      bad.push(type);
    at += 12 + length;
  }
  return bad;
}

function riffChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

function webp(order: Order, exifHeading = false): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x08 | 0x04; // EXIF and XMP flags
  vp8x.writeUIntLE(39, 4, 3);
  vp8x.writeUIntLE(29, 7, 3);
  const body = Buffer.concat([
    Buffer.from("WEBP", "latin1"),
    riffChunk("VP8X", vp8x),
    riffChunk("VP8L", Buffer.from([0x2f, 0x27, 0xc0, 0x1d, 0x00, 1, 2, 3])),
    riffChunk(
      "EXIF",
      exifHeading ? Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff(order)]) : tiff(order),
    ),
    riffChunk("XMP ", Buffer.from(XMP, "latin1")),
  ]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}
const fullBox = (type: string, version: number, ...parts: Buffer[]) =>
  box(type, Buffer.from([version, 0, 0, 0]), ...parts);

/** An `infe` (version 2): id, item type, a name, and a content type for `mime`. */
function infe(id: number, type: string, contentType?: string): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt16BE(id, 0);
  head.write(type, 4, "latin1");
  return fullBox(
    "infe",
    2,
    head,
    Buffer.from(`\0${contentType ? `${contentType}\0` : ""}`, "latin1"),
  );
}

/**
 * A HEIC: `ftyp`, `meta` naming an EXIF item and an XMP item, and their bytes
 * in `mdat` (construction method 0) or in the box's own `idat` (method 1).
 */
function heic(order: Order, inIdat: boolean, brand = "heic"): Buffer {
  const exifPayload = Buffer.concat([
    Buffer.from([0, 0, 0, 6]),
    Buffer.from("Exif\0\0", "latin1"),
    tiff(order),
  ]);
  const xmpPayload = Buffer.from(XMP, "latin1");
  const ftyp = box("ftyp", Buffer.from(`${brand}\0\0\0\0mif1${brand}`, "latin1"));
  const iinf = fullBox(
    "iinf",
    0,
    Buffer.from([0, 2]),
    infe(1, "Exif"),
    infe(2, "mime", "application/rdf+xml"),
  );
  const hdlr = fullBox("hdlr", 0, Buffer.from("\0\0\0\0pict\0\0\0\0\0\0\0\0\0\0\0\0\0", "latin1"));
  // iloc version 1: offset, length and base offset four bytes each, no index.
  const iloc = (exifAt: number, xmpAt: number) => {
    const items = [
      [1, exifAt, exifPayload.length],
      [2, xmpAt, xmpPayload.length],
    ];
    const parts = [Buffer.from([0x44, 0x40, 0, items.length])];
    for (const [id, offset, length] of items) {
      const item = Buffer.alloc(2 + 2 + 2 + 4 + 2 + 8);
      item.writeUInt16BE(id!, 0);
      item.writeUInt16BE(inIdat ? 1 : 0, 2);
      item.writeUInt16BE(0, 4);
      item.writeUInt32BE(0, 6);
      item.writeUInt16BE(1, 10);
      item.writeUInt32BE(offset!, 12);
      item.writeUInt32BE(length!, 16);
      parts.push(item);
    }
    return fullBox("iloc", 1, ...parts);
  };
  const data = Buffer.concat([exifPayload, xmpPayload]);
  if (inIdat) {
    const meta = fullBox("meta", 0, hdlr, iinf, iloc(0, exifPayload.length), box("idat", data));
    return Buffer.concat([ftyp, meta, box("mdat", Buffer.from([1, 2, 3, 4]))]);
  }
  // Measured once with placeholder offsets, then built with the real ones.
  const metaLength = fullBox("meta", 0, hdlr, iinf, iloc(0, 0)).length;
  const mdatData = ftyp.length + metaLength + 8;
  const meta = fullBox("meta", 0, hdlr, iinf, iloc(mdatData, mdatData + exifPayload.length));
  return Buffer.concat([ftyp, meta, box("mdat", data)]);
}

/** Runs `removeLocation` over a copy of `file`: what changed and what it is now. */
async function strip(file: Buffer) {
  const out = Buffer.from(file);
  const changed = await removeLocation(bytesInMemory(out));
  return { changed, out };
}

describe("taking the location out of a photo", () => {
  for (const order of ["II", "MM"] as const) {
    it(`empties a JPEG's GPS directory (${order}) and its XMP, keeping the rest in place`, async () => {
      const before = jpeg(order);
      expect(readTiff(before, exifIn(before))).toEqual({
        orientation: 6,
        make: "TestCam",
        gpsEntries: 4,
      });
      expect(placeIn(before.toString("latin1"))).toBe(true);

      const { changed, out } = await strip(before);
      expect(changed).toBe(true);
      expect(out.length).toBe(before.length);
      expect(readTiff(out, exifIn(out))).toEqual({
        orientation: 6,
        make: "TestCam",
        gpsEntries: 0,
      });
      // The coordinates themselves, not only the directory naming them.
      const exif = out.subarray(exifIn(out), exifIn(out) + 200);
      expect(exif.subarray(120, 168).every((b) => b === 0)).toBe(true);
      expect(placeIn(out.toString("latin1"))).toBe(false);
      expect(out.toString("latin1")).toContain('tiff:Orientation="6"');
      expect(out.toString("latin1")).toContain("<tiff:Make>TestCam</tiff:Make>");
      // The frame and the picture data are untouched, so it shows the same.
      expect(out.subarray(-(SOF0.length + SCAN.length))).toEqual(
        before.subarray(-(SOF0.length + SCAN.length)),
      );
      expect(imageSize(out)).toEqual({ width: 30, height: 40 });

      // Once done, there is nothing more to do.
      expect((await strip(out)).changed).toBe(false);
    });
  }

  it("empties the GPS of the extra pictures a JPEG's MPF index names", async () => {
    // The second picture, appended after the first, with an EXIF of its own.
    const second = jpeg("MM");
    const mpf = (offset: number) => {
      const body = Buffer.alloc(4 + 8 + 2 + 12 + 4 + 32);
      body.write("MPF\0", 0, "latin1");
      body.write("MM", 4, "latin1");
      body.writeUInt16BE(42, 6);
      body.writeUInt32BE(8, 8);
      body.writeUInt16BE(1, 12);
      body.writeUInt16BE(0xb002, 14);
      body.writeUInt16BE(7, 16);
      body.writeUInt32BE(32, 18);
      body.writeUInt32BE(26, 22);
      // Two entries of 16 bytes at 26: the first picture (offset 0), then the second.
      body.writeUInt32BE(offset, 4 + 26 + 16 + 8);
      return segment(0xe2, body);
    };
    const first = jpeg("II", [mpf(0)]);
    // The offset counts from the MPF TIFF header: four bytes into its segment's body.
    const mpfTiff = first.indexOf("MPF\0", 0, "latin1") + 4;
    const file = Buffer.concat([jpeg("II", [mpf(first.length - mpfTiff)]), second]);

    const { changed, out } = await strip(file);
    expect(changed).toBe(true);
    expect(readTiff(out, exifIn(out)).gpsEntries).toBe(0);
    const secondAt = first.length;
    expect(readTiff(out, secondAt + exifIn(out.subarray(secondAt)))).toEqual({
      orientation: 6,
      make: "TestCam",
      gpsEntries: 0,
    });
    expect(placeIn(out.toString("latin1"))).toBe(false);
  });

  for (const order of ["II", "MM"] as const) {
    it(`empties a PNG's eXIf (${order}) and XMP, and writes their checksums again`, async () => {
      const before = png(order);
      const { changed, out } = await strip(before);
      expect(changed).toBe(true);
      expect(out.length).toBe(before.length);
      const exif = out.indexOf("eXIf", 0, "latin1") + 4;
      expect(readTiff(out, exif)).toEqual({
        orientation: 6,
        make: "TestCam",
        gpsEntries: 0,
      });
      expect(placeIn(out.toString("latin1"))).toBe(false);
      expect(badChecksums(out)).toEqual([]);
      expect(imageSize(out)).toEqual({ width: 40, height: 30 });
    });
  }

  for (const heading of [false, true]) {
    it(`empties a WebP's EXIF${heading ? ' (after an "Exif" heading)' : ""} and XMP chunks`, async () => {
      const before = webp("II", heading);
      const { changed, out } = await strip(before);
      expect(changed).toBe(true);
      expect(out.length).toBe(before.length);
      const exif = out.indexOf("EXIF", 0, "latin1") + 8 + (heading ? 6 : 0);
      expect(readTiff(out, exif)).toEqual({
        orientation: 6,
        make: "TestCam",
        gpsEntries: 0,
      });
      expect(placeIn(out.toString("latin1"))).toBe(false);
      expect(out.readUInt32LE(4)).toBe(before.readUInt32LE(4));
      expect(imageSize(out)).toEqual({ width: 40, height: 30 });
    });
  }

  for (const [inIdat, brand] of [
    [false, "heic"],
    [true, "heic"],
    [false, "avif"],
  ] as const) {
    it(`empties a ${brand.toUpperCase()}'s EXIF and XMP items (${inIdat ? "in idat" : "in mdat"})`, async () => {
      const before = heic("MM", inIdat, brand);
      expect(locatedFormatOf(before)).toBe("heif");
      const { changed, out } = await strip(before);
      expect(changed).toBe(true);
      expect(out.length).toBe(before.length);
      expect(readTiff(out, exifIn(out))).toEqual({
        orientation: 6,
        make: "TestCam",
        gpsEntries: 0,
      });
      expect(placeIn(out.toString("latin1"))).toBe(false);
    });
  }

  it("leaves a photo with no location, and anything that is no photo, as it was", async () => {
    const noGps = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff("II", false)])),
      SOF0,
      SCAN,
    ]);
    for (const file of [
      noGps,
      Buffer.from("GPSLatitude=51,30.0N in a text file"),
      // An MP4 video's ftyp names no HEIF brand.
      box("ftyp", Buffer.from("isom\0\0\0\0isomiso2mp41", "latin1")),
    ]) {
      const { changed, out } = await strip(file);
      expect(changed).toBe(false);
      expect(out).toEqual(file);
    }
  });

  it("stops at lengths that point past the end, without throwing", async () => {
    const whole = jpeg("II");
    for (const cut of [10, 40, 120, whole.length - 30]) {
      await expect(strip(whole.subarray(0, cut))).resolves.toBeDefined();
    }
    for (const file of [png("II"), webp("MM"), heic("II", false)]) {
      for (const cut of [20, 60, file.length - 10]) {
        await expect(strip(file.subarray(0, cut))).resolves.toBeDefined();
      }
    }
  });

  it("leaves a PNG chunk cut off by the end of the file as it was", async () => {
    const file = png("II");
    const exifEnd = file.indexOf("iTXt", 0, "latin1") - 4;
    // Cut inside the eXIf chunk's checksum: its data is whole but the chunk is not.
    const cut = Buffer.from(file.subarray(0, exifEnd - 2));
    const { out } = await strip(cut);
    expect(out).toEqual(cut);
  });

  it("blanks GPS properties whatever their case, as DJI drones write them", () => {
    const xmp = Buffer.from(
      '<rdf:Description drone-dji:GpsLatitude="22.5" drone-dji:GpsLongtitude="114.1" exif:GPSLatitude="1,2N"/>' +
        "<drone-dji:GpsLongitude>114.1</drone-dji:GpsLongitude>",
      "latin1",
    );
    expect(clearXmpLocation(xmp, 0, xmp.length)).toBe(true);
    const text = xmp.toString("latin1");
    expect(text).not.toMatch(/22\.5|114\.1|1,2N/);
    expect(text).toContain("<rdf:Description");
  });

  it("reads XMP with unclosed GPS elements in linear time", () => {
    const xmp = Buffer.from("<exif:GPSLatitude>".repeat(4000), "latin1");
    const started = performance.now();
    clearXmpLocation(xmp, 0, xmp.length);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("a photo uploaded with its location", () => {
  let server: WorkspaceServer;
  let directory: string;
  let base: string;
  let owner: { token: string; id: string };

  beforeEach(async () => {
    directory = tempDir("photo-location");
    ({ server, base } = await startServer({
      dataDir: directory,
      rateLimits: false,
    }));
    owner = await harness.register(base, "owner");
  });
  afterEach(async () => {
    await server.stop();
    removeDir(directory);
  });

  async function upload(bytes: Buffer, type: string, name: string) {
    const general = server.store.channels.byName("general")!.id;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type }), name);
    const res = await fetch(`${base}/api/channels/${general}/files`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner.token}` },
      body: form,
    });
    expect(res.status).toBe(201);
    const { file } = (await res.json()) as {
      file: {
        id: string;
        size: number;
        width: number | null;
        height: number | null;
      };
    };
    const download = await fetch(`${base}/api/files/${file.id}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(download.status).toBe(200);
    return { file, stored: Buffer.from(await download.arrayBuffer()) };
  }

  it("is stored without it, upright, at the size recorded", async () => {
    const before = jpeg("II");
    const { file, stored } = await upload(before, "image/jpeg", "garden.jpg");
    expect(readTiff(stored, exifIn(stored))).toEqual({
      orientation: 6,
      make: "TestCam",
      gpsEntries: 0,
    });
    expect(placeIn(stored.toString("latin1"))).toBe(false);
    expect(file.size).toBe(before.length);
    expect(stored.length).toBe(file.size);
    expect({ width: file.width, height: file.height }).toEqual({
      width: 30,
      height: 40,
    });
    expect(server.store.files.blobSizes().get(file.id)).toBe(stored.length);
  });

  it("is stored without it whatever type it is sent as", async () => {
    const { stored } = await upload(webp("MM"), "application/octet-stream", "photo.bin");
    expect(placeIn(stored.toString("latin1"))).toBe(false);
  });

  it("leaves any other file byte for byte", async () => {
    const text = Buffer.from("exif:GPSLatitude='51,30.0N' is only words here");
    const { stored } = await upload(text, "text/plain", "notes.txt");
    expect(stored).toEqual(text);
  });
});
