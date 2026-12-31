import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";
import { crc32 } from "node:zlib";

/**
 * Takes where a photo was taken out of it before anyone else can download it.
 * A phone writes the place into a photo's EXIF (the GPS directory) and often
 * into its XMP too, and a picture used to be stored byte for byte, so anyone
 * in the conversation could read the sender's home off it.
 *
 * Nothing is decoded or encoded again, and nothing moves: the GPS directory
 * and the values it points to are overwritten with zeros, and XMP's GPS
 * properties with spaces, in place. So the file keeps its size and every other
 * byte, its orientation, colour profile and camera details among them, and a
 * picture already counted against storage needs no recounting. A directory
 * left empty, or whitespace in XMP, is still well formed to every reader.
 *
 * Covers JPEG (EXIF and XMP in APP1, and the extra pictures an MPF index
 * names, which phones add for depth and HDR), PNG (eXIf, uncompressed XMP in
 * iTXt), WebP (EXIF and XMP chunks) and HEIF, so HEIC and AVIF (the Exif item
 * and an XMP item, wherever `iloc` puts them). Anything else is left alone.
 */

/** Random access to a file's bytes, on disk or in memory. */
export interface Bytes {
  readonly size: number;
  /** Up to `length` bytes from `at`; fewer at the end. */
  read(at: number, length: number): Promise<Buffer>;
  write(at: number, bytes: Buffer): Promise<void>;
}

/** The kinds of picture `removeLocation` reads. */
export type LocatedFormat = "jpeg" | "png" | "webp" | "heif";

/** How far a walk goes before it gives up: enough for any real picture. */
const MAX_BLOCKS = 10_000;
/** The most metadata read in one piece: EXIF and XMP are far smaller. */
const MAX_METADATA = 16 * 1024 * 1024;
/** The most extra pictures followed from a JPEG's MPF index. */
const MAX_MPF_PICTURES = 16;

const HEIF_BRANDS = new Set([
  "mif1",
  "mif2",
  "msf1",
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "avif",
  "avis",
]);

/** Which picture its first bytes say it is, of the ones that can carry a location. */
export function locatedFormatOf(head: Uint8Array): LocatedFormat | null {
  const at = (offset: number, ...expected: number[]) =>
    head.length >= offset + expected.length && expected.every((b, i) => head[offset + i] === b);
  const ascii = (offset: number, text: string) =>
    at(offset, ...Array.from(text, (c) => c.charCodeAt(0)));
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(4, "ftyp") && head.length >= 16) {
    const size = Math.min(
      head.length,
      head[0]! * 2 ** 24 + head[1]! * 2 ** 16 + head[2]! * 256 + head[3]!,
    );
    const brand = (offset: number) => String.fromCharCode(...head.subarray(offset, offset + 4));
    // The major brand, then the compatible ones after the minor version.
    if (HEIF_BRANDS.has(brand(8))) return "heif";
    for (let offset = 16; offset + 4 <= size; offset += 4)
      if (HEIF_BRANDS.has(brand(offset))) return "heif";
  }
  return null;
}

/**
 * Removes the location from the picture in `bytes`, in place. True when
 * anything changed; false for a picture that had none, or for anything that
 * is not a picture this reads.
 */
export async function removeLocation(bytes: Bytes): Promise<boolean> {
  const format = locatedFormatOf(await bytes.read(0, 64));
  if (!format) return false;
  try {
    if (format === "jpeg") return await fromJpeg(bytes, 0, true);
    if (format === "png") return await fromPng(bytes);
    if (format === "webp") return await fromWebp(bytes);
    return await fromHeif(bytes);
  } catch (err) {
    // A picture whose own lengths point past its end; whatever was found
    // before that is already written.
    if (err instanceof RangeError) return false;
    throw err;
  }
}

/** `removeLocation` for a file on disk, flushed to it when anything changed. */
export async function removeLocationFromFile(path: string): Promise<boolean> {
  const handle = await open(path, "r+");
  try {
    const changed = await removeLocation(await bytesOnDisk(handle));
    if (changed) await handle.sync();
    return changed;
  } finally {
    await handle.close();
  }
}

export function bytesInMemory(buffer: Buffer): Bytes {
  return {
    size: buffer.length,
    read: async (at, length) =>
      Buffer.from(
        buffer.subarray(Math.min(at, buffer.length), Math.min(buffer.length, at + length)),
      ),
    write: async (at, bytes) => {
      bytes.copy(buffer, at);
    },
  };
}

export async function bytesOnDisk(handle: FileHandle): Promise<Bytes> {
  const { size } = await handle.stat();
  return {
    size,
    read: async (at, length) => {
      const wanted = Math.max(0, Math.min(length, size - at));
      const buffer = Buffer.alloc(wanted);
      const { bytesRead } = await handle.read(buffer, 0, wanted, at);
      return buffer.subarray(0, bytesRead);
    },
    write: async (at, bytes) => {
      await handle.write(bytes, 0, bytes.length, at);
    },
  };
}

/** Bytes per value of each TIFF field type; 0 for a type this does not know. */
const TIFF_TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const GPS_DIRECTORY_TAG = 0x8825;

/**
 * Empties the GPS directory of the TIFF structure (EXIF) at `tiff` in `buf`,
 * read no further than `end`: its entries, and the values they point to.
 * True when anything was there to remove.
 */
export function clearTiffLocation(buf: Buffer, tiff: number, end: number): boolean {
  end = Math.min(end, buf.length);
  if (tiff < 0 || tiff + 8 > end) return false;
  const order = buf.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return false;
  const le = order === "II";
  const u16 = (at: number) => (le ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  if (u16(tiff + 2) !== 42) return false;

  /** Zeroes `buf` from `from` to `to`, saying whether anything there was not zero. */
  const zero = (from: number, to: number): boolean => {
    from = Math.max(from, tiff + 8);
    to = Math.min(to, end);
    if (from >= to) return false;
    const had = buf.subarray(from, to).some((b) => b !== 0);
    buf.fill(0, from, to);
    return had;
  };

  const clearDirectory = (offset: number): boolean => {
    const at = tiff + offset;
    if (offset < 8 || at + 2 > end) return false;
    const count = Math.min(u16(at), Math.floor((end - at - 2) / 12));
    let changed = false;
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12;
      const size = (TIFF_TYPE_SIZE[u16(entry + 2)] ?? 0) * u32(entry + 4);
      // A value longer than four bytes lives elsewhere, at the offset given.
      if (size > 4) changed = zero(tiff + u32(entry + 8), tiff + u32(entry + 8) + size) || changed;
    }
    // The count, the entries and the link to a next directory: an empty directory.
    return zero(at, at + 2 + count * 12 + 4) || changed;
  };

  let changed = false;
  const seen = new Set<number>();
  // IFD0, where the GPS directory is linked from, then the few after it.
  let offset = u32(tiff + 4);
  for (let n = 0; n < 4 && offset >= 8 && !seen.has(offset); n++) {
    seen.add(offset);
    const at = tiff + offset;
    if (at + 2 > end) break;
    const count = u16(at);
    const entries = Math.min(count, Math.floor((end - at - 2) / 12));
    for (let i = 0; i < entries; i++) {
      const entry = at + 2 + i * 12;
      if (u16(entry) === GPS_DIRECTORY_TAG) changed = clearDirectory(u32(entry + 8)) || changed;
    }
    const next = at + 2 + count * 12;
    offset = next + 4 <= end ? u32(next) : 0;
  }
  return changed;
}

// Case-blind, since DJI drones write drone-dji:GpsLatitude and the like.
const XMP_GPS_ELEMENT = /<([A-Za-z_][\w.-]*:[Gg][Pp][Ss][A-Za-z]*)(?=[\s/>])/g;
const XMP_GPS_ATTRIBUTE =
  /(?<=\s)[A-Za-z_][\w.-]*:[Gg][Pp][Ss][A-Za-z]*\s*=\s*(?:"[^"]{0,1024}"|'[^']{0,1024}')/g;

/**
 * Blanks every GPS property (`exif:GPSLatitude` and the rest) in the XMP
 * between `start` and `end`, as attribute or as element, with spaces, which
 * XML reads as nothing. True when there was one.
 */
export function clearXmpLocation(buf: Buffer, start: number, end: number): boolean {
  const text = buf.toString("latin1", start, Math.min(end, buf.length));
  const out = Buffer.from(text, "latin1");
  let changed = false;
  const blank = (from: number, to: number) => {
    out.fill(0x20, from, to);
    changed = true;
  };
  for (const match of text.matchAll(XMP_GPS_ATTRIBUTE))
    blank(match.index, match.index + match[0].length);
  XMP_GPS_ELEMENT.lastIndex = 0;
  for (let match = XMP_GPS_ELEMENT.exec(text); match; match = XMP_GPS_ELEMENT.exec(text)) {
    const close = text.indexOf(">", match.index);
    if (close < 0) break;
    let to: number;
    if (text[close - 1] === "/") to = close + 1;
    else {
      const closing = text.indexOf(`</${match[1]}`, close);
      const closingEnd = closing < 0 ? -1 : text.indexOf(">", closing);
      // Without its end tag the rest cannot be read safely; leave it.
      if (closingEnd < 0) break;
      to = closingEnd + 1;
    }
    blank(match.index, to);
    XMP_GPS_ELEMENT.lastIndex = to;
  }
  if (changed) out.copy(buf, start);
  return changed;
}

const EXIF_HEADER = Buffer.from("Exif\0\0", "latin1");
const XMP_HEADER = Buffer.from("http://ns.adobe.com/xap/1.0/\0", "latin1");
const XMP_EXTENSION_HEADER = Buffer.from("http://ns.adobe.com/xmp/extension/\0", "latin1");
const startsWith = (buf: Buffer, prefix: Buffer, at = 0) =>
  buf.length >= at + prefix.length && buf.subarray(at, at + prefix.length).equals(prefix);

/**
 * A JPEG's segments up to its picture data: APP1 holds EXIF and XMP, and
 * APP2 may hold an MPF index of further pictures in the same file, each a
 * JPEG of its own with metadata of its own.
 */
async function fromJpeg(bytes: Bytes, start: number, followMpf: boolean): Promise<boolean> {
  let changed = false;
  let at = start + 2;
  const more: number[] = [];
  for (let n = 0; n < MAX_BLOCKS && at + 4 <= bytes.size; n++) {
    const head = await bytes.read(at, 4);
    if (head.length < 4 || head[0] !== 0xff) break;
    const marker = head[1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Markers that stand alone, with no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }
    // The picture data, or its end: no metadata after this.
    if (marker === 0xda || marker === 0xd9) break;
    const length = head.readUInt16BE(2);
    if (length < 2) break;
    if (marker === 0xe1 || (marker === 0xe2 && followMpf)) {
      const segment = await bytes.read(at + 4, length - 2);
      let found = false;
      if (marker === 0xe1 && startsWith(segment, EXIF_HEADER))
        found = clearTiffLocation(segment, EXIF_HEADER.length, segment.length);
      else if (
        marker === 0xe1 &&
        (startsWith(segment, XMP_HEADER) || startsWith(segment, XMP_EXTENSION_HEADER))
      )
        found = clearXmpLocation(segment, 0, segment.length);
      else if (marker === 0xe2 && startsWith(segment, Buffer.from("MPF\0", "latin1")))
        for (const offset of mpfPictures(segment, 4)) more.push(at + 4 + 4 + offset);
      if (found) {
        await bytes.write(at + 4, segment);
        changed = true;
      }
    }
    at += 2 + length;
  }
  for (const picture of more.slice(0, MAX_MPF_PICTURES)) {
    const head = await bytes.read(picture, 3);
    if (head.length === 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
      changed = (await fromJpeg(bytes, picture, false)) || changed;
  }
  return changed;
}

/**
 * Where the further pictures of an MPF index start, counted from its TIFF
 * header at `tiff`: tag 0xB002 lists 16 bytes a picture, its offset in the
 * third four. The first picture, the one this file shows, has offset 0.
 */
function mpfPictures(buf: Buffer, tiff: number): number[] {
  if (tiff + 8 > buf.length) return [];
  const order = buf.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return [];
  const le = order === "II";
  const u16 = (at: number) => (le ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number) => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  const directory = tiff + u32(tiff + 4);
  if (directory + 2 > buf.length) return [];
  const count = Math.min(u16(directory), Math.floor((buf.length - directory - 2) / 12));
  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + i * 12;
    if (u16(entry) !== 0xb002) continue;
    const list = tiff + u32(entry + 8);
    const pictures = Math.floor(u32(entry + 4) / 16);
    const offsets: number[] = [];
    for (
      let p = 0;
      p < pictures && p <= MAX_MPF_PICTURES && list + p * 16 + 16 <= buf.length;
      p++
    ) {
      const offset = u32(list + p * 16 + 8);
      if (offset > 0) offsets.push(offset);
    }
    return offsets;
  }
  return [];
}

const XMP_KEYWORD = Buffer.from("XML:com.adobe.xmp\0", "latin1");

/**
 * A PNG's chunks to its end: EXIF in eXIf, XMP in an iTXt chunk named for it.
 * A chunk that changes gets its checksum again. Compressed XMP is left alone,
 * since it cannot change in place; writers store XMP uncompressed.
 */
async function fromPng(bytes: Bytes): Promise<boolean> {
  let changed = false;
  let at = 8;
  // Image data chunks are not counted, so XMP after many small IDAT chunks is still reached.
  for (let n = 0; n < MAX_BLOCKS && at + 12 <= bytes.size;) {
    const head = await bytes.read(at, 8);
    const length = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    if (type === "IEND") break;
    if (type !== "IDAT") n++;
    // A chunk cut off by the end of the file is left alone: rewriting it would grow the file.
    const whole = at + 12 + length <= bytes.size;
    if ((type === "eXIf" || type === "iTXt") && length <= MAX_METADATA && whole) {
      const data = await bytes.read(at + 8, length);
      let found = false;
      if (type === "eXIf") {
        // Some writers keep JPEG's "Exif" heading in front of the TIFF header.
        const tiff = startsWith(data, EXIF_HEADER) ? EXIF_HEADER.length : 0;
        found = clearTiffLocation(data, tiff, data.length);
      } else if (startsWith(data, XMP_KEYWORD) && data[XMP_KEYWORD.length] === 0) {
        // Keyword, compression flag and method, then a language and a translated keyword.
        const language = data.indexOf(0, XMP_KEYWORD.length + 2);
        const translated = language < 0 ? -1 : data.indexOf(0, language + 1);
        if (translated >= 0) found = clearXmpLocation(data, translated + 1, data.length);
      }
      if (found) {
        const checksum = Buffer.alloc(4);
        checksum.writeUInt32BE(crc32(data, crc32(Buffer.from(type, "latin1"))));
        await bytes.write(at + 8, Buffer.concat([data, checksum]));
        changed = true;
      }
    }
    at += 12 + length;
  }
  return changed;
}

/** A WebP's RIFF chunks: EXIF and XMP each have their own. */
async function fromWebp(bytes: Bytes): Promise<boolean> {
  let changed = false;
  const end = Math.min(bytes.size, 8 + (await bytes.read(4, 4)).readUInt32LE(0));
  let at = 12;
  for (let n = 0; n < MAX_BLOCKS && at + 8 <= end; n++) {
    const head = await bytes.read(at, 8);
    const type = head.toString("latin1", 0, 4);
    const length = head.readUInt32LE(4);
    if ((type === "EXIF" || type === "XMP ") && length <= MAX_METADATA) {
      const data = await bytes.read(at + 8, length);
      const found =
        type === "EXIF"
          ? clearTiffLocation(
              data,
              startsWith(data, EXIF_HEADER) ? EXIF_HEADER.length : 0,
              data.length,
            )
          : clearXmpLocation(data, 0, data.length);
      if (found) {
        await bytes.write(at + 8, data);
        changed = true;
      }
    }
    // Chunks are padded to an even length.
    at += 8 + length + (length & 1);
  }
  return changed;
}

/** A box's type, where its contents start and where it ends, in `buf` from `at`. */
function boxAt(
  buf: Buffer,
  at: number,
  end: number,
): { type: string; body: number; end: number } | null {
  if (at + 8 > end) return null;
  let size = buf.readUInt32BE(at);
  let body = at + 8;
  if (size === 1) {
    if (at + 16 > end) return null;
    size = Number(buf.readBigUInt64BE(at + 8));
    body = at + 16;
  } else if (size === 0) size = end - at;
  if (size < body - at || at + size > end) return null;
  return { type: buf.toString("latin1", at + 4, at + 8), body, end: at + size };
}

/**
 * A HEIF picture (HEIC, AVIF): its top-level `meta` box says which items are
 * EXIF or XMP (`iinf`) and where their bytes are (`iloc`), in the file or in
 * the box's own `idat`.
 */
async function fromHeif(bytes: Bytes): Promise<boolean> {
  let at = 0;
  for (let n = 0; n < MAX_BLOCKS && at + 8 <= bytes.size; n++) {
    const head = await bytes.read(at, 16);
    if (head.length < 8) break;
    let size = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    if (size === 1) size = head.length >= 16 ? Number(head.readBigUInt64BE(8)) : 0;
    else if (size === 0) size = bytes.size - at;
    if (size < 8) break;
    if (type === "meta") {
      if (size > MAX_METADATA) return false;
      return heifItems(bytes, await bytes.read(at, size), at);
    }
    at += size;
  }
  return false;
}

async function heifItems(bytes: Bytes, meta: Buffer, metaAt: number): Promise<boolean> {
  const top = boxAt(meta, 0, meta.length);
  if (!top) return false;
  const exif = new Set<number>();
  const xmp = new Set<number>();
  let iloc: { body: number; end: number } | null = null;
  let idat: number | null = null;
  // `meta` is a full box: a version and flags come before its children.
  for (let at = top.body + 4, n = 0; n < MAX_BLOCKS; n++) {
    const child = boxAt(meta, at, top.end);
    if (!child) break;
    if (child.type === "iinf") readItemInfo(meta, child, exif, xmp);
    else if (child.type === "iloc") iloc = child;
    else if (child.type === "idat") idat = metaAt + child.body;
    at = child.end;
  }
  if (!iloc || (exif.size === 0 && xmp.size === 0)) return false;
  let changed = false;
  for (const item of readItemLocations(meta, iloc, idat)) {
    const isExif = exif.has(item.id);
    if (!isExif && !xmp.has(item.id)) continue;
    const total = item.extents.reduce((sum, e) => sum + e.length, 0);
    if (total === 0 || total > MAX_METADATA) continue;
    const parts = await Promise.all(item.extents.map((e) => bytes.read(e.offset, e.length)));
    const data = Buffer.concat(parts);
    let found: boolean;
    if (isExif) {
      // Where the TIFF header starts, after the four bytes that say so.
      if (data.length < 4) continue;
      let tiff = 4 + data.readUInt32BE(0);
      if (
        !["II", "MM"].includes(data.toString("latin1", tiff, tiff + 2)) &&
        startsWith(data, EXIF_HEADER, 4)
      )
        tiff = 4 + EXIF_HEADER.length;
      found = clearTiffLocation(data, tiff, data.length);
    } else found = clearXmpLocation(data, 0, data.length);
    if (!found) continue;
    let from = 0;
    for (const [i, extent] of item.extents.entries()) {
      await bytes.write(extent.offset, data.subarray(from, from + parts[i]!.length));
      from += parts[i]!.length;
    }
    changed = true;
  }
  return changed;
}

/** The ids of the EXIF items and the XMP items `iinf` lists. */
function readItemInfo(
  meta: Buffer,
  box: { body: number; end: number },
  exif: Set<number>,
  xmp: Set<number>,
): void {
  const version = meta[box.body]!;
  let at = box.body + 4 + (version === 0 ? 2 : 4);
  for (let n = 0; n < MAX_BLOCKS; n++) {
    const infe = boxAt(meta, at, box.end);
    if (!infe) break;
    at = infe.end;
    if (infe.type !== "infe") continue;
    const v = meta[infe.body]!;
    // Versions 0 and 1 name no item type, so they hold no EXIF.
    if (v < 2) continue;
    let p = infe.body + 4;
    const id = v === 2 ? meta.readUInt16BE(p) : meta.readUInt32BE(p);
    p += (v === 2 ? 2 : 4) + 2;
    const type = meta.toString("latin1", p, p + 4);
    p += 4;
    if (type === "Exif") exif.add(id);
    else if (type === "mime") {
      const nameEnd = meta.indexOf(0, p);
      if (nameEnd < 0 || nameEnd >= infe.end) continue;
      const typeEnd = meta.indexOf(0, nameEnd + 1);
      const contentType = meta.toString(
        "latin1",
        nameEnd + 1,
        typeEnd < 0 ? infe.end : Math.min(typeEnd, infe.end),
      );
      if (contentType === "application/rdf+xml") xmp.add(id);
    }
  }
}

/**
 * Where each item's bytes are, as `iloc` says: file offsets, or offsets in
 * `idat` (construction method 1). Items kept in another file are skipped.
 */
function readItemLocations(
  meta: Buffer,
  box: { body: number; end: number },
  idat: number | null,
): { id: number; extents: { offset: number; length: number }[] }[] {
  const version = meta[box.body]!;
  let p = box.body + 4;
  const offsetSize = meta[p]! >> 4;
  const lengthSize = meta[p]! & 0x0f;
  const baseSize = meta[p + 1]! >> 4;
  const indexSize = version === 1 || version === 2 ? meta[p + 1]! & 0x0f : 0;
  p += 2;
  const count = version < 2 ? meta.readUInt16BE(p) : meta.readUInt32BE(p);
  p += version < 2 ? 2 : 4;
  const sized = (size: number): number => {
    const value =
      size === 0
        ? 0
        : size === 4
          ? meta.readUInt32BE(p)
          : size === 8
            ? Number(meta.readBigUInt64BE(p))
            : NaN;
    if (Number.isNaN(value)) throw new RangeError("unreadable iloc field size");
    p += size;
    return value;
  };
  const items: { id: number; extents: { offset: number; length: number }[] }[] = [];
  for (let i = 0; i < Math.min(count, MAX_BLOCKS) && p < box.end; i++) {
    const id = version < 2 ? meta.readUInt16BE(p) : meta.readUInt32BE(p);
    p += version < 2 ? 2 : 4;
    let method = 0;
    if (version === 1 || version === 2) {
      method = meta.readUInt16BE(p) & 0x0f;
      p += 2;
    }
    const reference = meta.readUInt16BE(p);
    p += 2;
    const base = sized(baseSize);
    const extentCount = meta.readUInt16BE(p);
    p += 2;
    const extents: { offset: number; length: number }[] = [];
    for (let e = 0; e < extentCount; e++) {
      if (indexSize > 0) sized(indexSize);
      const offset = sized(offsetSize);
      const length = sized(lengthSize);
      extents.push({ offset: base + offset, length });
    }
    const origin = method === 0 && reference === 0 ? 0 : method === 1 ? idat : null;
    if (origin === null || extents.some((e) => e.length === 0)) continue;
    items.push({
      id,
      extents: extents.map((e) => ({
        offset: origin + e.offset,
        length: e.length,
      })),
    });
  }
  return items;
}
