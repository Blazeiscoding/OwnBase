// The emoji font's slices, for scripts/generate-emoji.mjs.
//
// @fontsource/noto-color-emoji ships the font two ways: whole, with every
// glyph both as layered vectors (COLRv1) and as SVG, and cut into slices that
// hold only the SVG copy. The app draws the vectors, so the whole font is read,
// its SVG copy left out, and it is cut along the package's own slices with
// fontTools' subsetter, a Python tool only the maintainer needs: the slices are
// checked in with the hash of each, so neither a build nor the checks run it.
// Each slice keeps the glyphs its characters reach through the font's
// ligatures, so a flag or a family stays one emoji.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, constants, inflateSync } from "node:zlib";

/** The tags a WOFF2 table directory names by number, in the format's order. */
export const KNOWN_TAGS =
  "cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
    .match(/.{4} ?/g)
    .map((tag) => tag.slice(0, 4));

/** A WOFF (version 1) font's tables, unpacked: [{ tag, data }]. */
export function woffTables(font) {
  if (font.toString("latin1", 0, 4) !== "wOFF") throw new Error("Not a WOFF font");
  const count = font.readUInt16BE(12);
  const tables = [];
  for (let i = 0; i < count; i++) {
    const at = 44 + i * 20;
    const tag = font.toString("latin1", at, at + 4);
    const offset = font.readUInt32BE(at + 4);
    const stored = font.readUInt32BE(at + 8);
    const length = font.readUInt32BE(at + 12);
    const bytes = font.subarray(offset, offset + stored);
    const data = stored < length ? inflateSync(bytes) : Buffer.from(bytes);
    if (data.length !== length) throw new Error(`The font's ${tag} table is not whole`);
    tables.push({ tag, data });
  }
  return { flavor: font.readUInt32BE(4), tables };
}

const pad4 = (n) => Math.ceil(n / 4) * 4;

/** An OpenType font file from its tables, as fontTools reads one. */
export function sfnt(flavor, tables) {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const count = sorted.length;
  const power = 2 ** Math.floor(Math.log2(count));
  const header = Buffer.alloc(12 + count * 16);
  header.writeUInt32BE(flavor, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(power * 16, 6);
  header.writeUInt16BE(Math.log2(power), 8);
  header.writeUInt16BE(count * 16 - power * 16, 10);
  let offset = header.length;
  const parts = [header];
  sorted.forEach(({ tag, data }, i) => {
    const row = 12 + i * 16;
    header.write(tag, row, 4, "latin1");
    header.writeUInt32BE(0, row + 4); // fontTools does not check the checksums.
    header.writeUInt32BE(offset, row + 8);
    header.writeUInt32BE(data.length, row + 12);
    parts.push(data, Buffer.alloc(pad4(data.length) - data.length));
    offset += pad4(data.length);
  });
  return Buffer.concat(parts);
}

/** An OpenType font file's tables: [{ tag, data }], in its directory's order. */
export function sfntTables(font) {
  const count = font.readUInt16BE(4);
  const tables = [];
  for (let i = 0; i < count; i++) {
    const row = 12 + i * 16;
    const offset = font.readUInt32BE(row + 8);
    tables.push({
      tag: font.toString("latin1", row, row + 4),
      data: font.subarray(offset, offset + font.readUInt32BE(row + 12)),
    });
  }
  return { flavor: font.readUInt32BE(0), tables };
}

/**
 * WOFF2 from an OpenType font's tables, none of them transformed: transforming
 * glyf and loca would save little on a font whose pictures are in COLR.
 */
export function woff2(flavor, tables) {
  const sorted = [...tables].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const base128 = (value) => {
    const bytes = [value & 0x7f];
    for (value = Math.floor(value / 128); value > 0; value = Math.floor(value / 128))
      bytes.unshift((value & 0x7f) | 0x80);
    return Buffer.from(bytes);
  };
  const directory = Buffer.concat(
    sorted.map(({ tag, data }) => {
      const known = KNOWN_TAGS.indexOf(tag);
      // glyf and loca say "not transformed" with version 3; every other table with 0.
      const version = tag === "glyf" || tag === "loca" ? 3 << 6 : 0;
      const flags = Buffer.from([(known < 0 ? 63 : known) | version]);
      const name = known < 0 ? Buffer.from(tag, "latin1") : Buffer.alloc(0);
      return Buffer.concat([flags, name, base128(data.length)]);
    }),
  );
  const stream = Buffer.concat(sorted.map((table) => table.data));
  const compressed = brotliCompressSync(stream, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT,
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_LGWIN]: 24,
      [constants.BROTLI_PARAM_SIZE_HINT]: stream.length,
    },
  });
  const end = 48 + directory.length + compressed.length;
  const length = pad4(end);
  const header = Buffer.alloc(48);
  header.write("wOF2", 0, "latin1");
  header.writeUInt32BE(flavor, 4);
  header.writeUInt32BE(length, 8);
  header.writeUInt16BE(sorted.length, 12);
  header.writeUInt32BE(
    sorted.reduce((sum, table) => sum + 16 + pad4(table.data.length), 12),
    16,
  );
  header.writeUInt32BE(compressed.length, 20);
  header.writeUInt16BE(1, 24); // the font's own version, 1.0
  return Buffer.concat([header, directory, compressed, Buffer.alloc(length - end)]);
}

/** The fontTools release the slices are cut with, so the same input gives the same slices. */
export const FONTTOOLS = "4.69.1";

/** The Python to run fontTools with: OWNBASE_PYTHON, or python3. */
const python = () => process.env.OWNBASE_PYTHON || "python3";

/** Stops with what to install when fontTools is missing or another release. */
function checkFontTools() {
  let version;
  try {
    version = execFileSync(python(), ["-c", "import fontTools; print(fontTools.version)"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    version = null;
  }
  if (version !== FONTTOOLS)
    throw new Error(
      `Cutting the emoji font needs fontTools ${FONTTOOLS}${version ? ` (found ${version})` : ""}: ` +
        `python3 -m pip install fonttools==${FONTTOOLS}, or name another Python in OWNBASE_PYTHON`,
    );
}

/**
 * The part of an OpenType font that draws `codes`, as an OpenType font: every
 * glyph those characters reach, through any of its ligatures, with its colour
 * layers. Cut by fontTools' subsetter, whose COLRv1 support is what Google
 * Fonts slices this same font with.
 */
export function subset(font, codes) {
  checkFontTools();
  const dir = mkdtempSync(join(tmpdir(), "ownbase-emoji-"));
  try {
    writeFileSync(join(dir, "in.ttf"), font);
    const hex = (code) => code.toString(16);
    writeFileSync(join(dir, "codes.txt"), codes.map(hex).join("\n"));
    execFileSync(
      python(),
      [
        "-m",
        "fontTools.subset",
        join(dir, "in.ttf"),
        `--unicodes-file=${join(dir, "codes.txt")}`,
        "--layout-features=*",
        "--name-IDs=*",
        "--name-languages=*",
        `--output-file=${join(dir, "out.ttf")}`,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    return readFileSync(join(dir, "out.ttf"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
