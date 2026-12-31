export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** The type an image's first bytes say it is, or null for anything else. */
export function imageTypeOf(bytes: Uint8Array): ImageType | null {
  const at = (offset: number, ...expected: number[]) =>
    bytes.length >= offset + expected.length && expected.every((b, i) => bytes[offset + i] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  // "RIFF", four bytes of length, "WEBP".
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  return null;
}

/**
 * Reads pixel dimensions straight out of image headers — no native decoder.
 * Clients use these to reserve space before the image loads, so timelines
 * don't jump. A JPEG's are as it shows, its EXIF orientation applied, as
 * browsers draw it. Returns null for anything unrecognized.
 */
export function imageSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 24) return null;
  const type = imageTypeOf(buf);

  // PNG: 8-byte signature, then IHDR with width/height as big-endian uint32.
  if (type === "image/png") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }

  // GIF: "GIF87a"/"GIF89a", then little-endian uint16 width/height.
  if (type === "image/gif") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }

  // WebP: VP8/VP8L/VP8X each store size differently.
  if (type === "image/webp") {
    const format = buf.toString("ascii", 12, 16);
    if (format === "VP8 " && buf.length >= 30) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (format === "VP8L" && buf.length >= 25) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (format === "VP8X" && buf.length >= 30) {
      const width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
      const height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
      return { width, height };
    }
    return null;
  }

  // JPEG: walk the marker segments to the SOFn frame header, noting the EXIF
  // orientation on the way, since a phone stores a portrait photo sideways.
  if (type === "image/jpeg") {
    let offset = 2;
    let orientation: number | null = null;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1]!;
      const end = Math.min(buf.length, offset + 2 + buf.readUInt16BE(offset + 2));
      if (marker === 0xe1) orientation ??= exifOrientation(buf, offset + 4, end);
      // SOFn frames carry the dimensions; SOF4/8/12 are not frame headers.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        // 5 to 8 turn it a quarter, so it shows with its sides swapped.
        return orientation !== null && orientation >= 5 && orientation <= 8
          ? { width: height, height: width }
          : { width, height };
      }
      offset += 2 + buf.readUInt16BE(offset + 2);
    }
  }

  return null;
}

/**
 * The EXIF orientation (tag 0x0112) in a JPEG's APP1 segment, read between
 * `start` and `end`, or null when the segment is not EXIF or does not say.
 * Only the first directory is read, where cameras put it.
 */
function exifOrientation(buf: Buffer, start: number, end: number): number | null {
  // "Exif" and two zeros, then a TIFF header: byte order, 42, and where the first directory is.
  if (end - start < 14 || buf.toString("latin1", start, start + 6) !== "Exif\0\0") return null;
  const tiff = start + 6;
  const order = buf.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return null;
  const u16 = (at: number) => (order === "II" ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number) => (order === "II" ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  if (u16(tiff + 2) !== 42) return null;
  const directory = tiff + u32(tiff + 4);
  if (directory + 2 > end) return null;
  const entries = u16(directory);
  for (let i = 0; i < entries; i++) {
    // Each entry: tag, type, count, then the value itself when it fits in four bytes.
    const entry = directory + 2 + i * 12;
    if (entry + 12 > end) return null;
    if (u16(entry) !== 0x0112) continue;
    return u16(entry + 2) === 3 ? u16(entry + 8) : null;
  }
  return null;
}
