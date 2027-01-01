// Maintainer command: node scripts/generate-emoji.mjs
//
// Writes the files the emoji in the app come from. All are checked in, so a
// build needs neither this script nor the packages it reads:
//
//   packages/ui/src/lib/emojiData.json  every emoji the pickers offer, with
//     the names Slack knows them by, from @emoji-mart/data
//   packages/ui/fonts/noto-color-emoji-*.woff2  Noto Color Emoji, from
//     @fontsource/noto-color-emoji, without the copy of every glyph it does
//     not need, cut into the package's slices (see emoji-font.mjs)
//   packages/ui/fonts/noto-color-emoji.json  what the slices were cut from,
//     and each one's hash, so --check needs no Python
//   packages/ui/fonts/OFL.txt  the font's license, which travels with it
//   packages/ui/src/emoji.css  the faces that load the font's slices
//   packages/server/src/import/slackEmoji.json  Slack's reaction names and
//     the emoji each stands for, for bringing in a Slack export
//
// Run it again after changing the version of either package. With --check it
// writes nothing and fails if a file is not what it would write.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import {
  FONTTOOLS,
  KNOWN_TAGS,
  sfnt,
  sfntTables,
  subset,
  woff2,
  woffTables,
} from "./emoji-font.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const installed = createRequire(join(root, "package.json"));

/** The sections of the picker, in Slack's order and under its names. */
const CATEGORY_NAMES = {
  people: "Smileys & People",
  nature: "Animals & Nature",
  foods: "Food & Drink",
  activity: "Activity",
  places: "Travel & Places",
  objects: "Objects",
  symbols: "Symbols",
  flags: "Flags",
};

/** The flags that are not a country's, in Unicode's order, before the countries. */
const OTHER_FLAGS = ["🏁", "🚩", "🎌", "🏴", "🏳️", "🏳️‍🌈", "🏳️‍⚧️", "🏴‍☠️"];

/**
 * Where a flag goes: the others first, then each country by its two letters,
 * then England, Scotland and Wales. The data lists them by shortcode, which
 * puts China and Germany ("cn", "de") before Afghanistan ("flag-af").
 */
function flagPlace([char]) {
  const other = OTHER_FLAGS.indexOf(char);
  if (other >= 0) return `0${String(other).padStart(2, "0")}`;
  const letters = [...char]
    .map((c) => c.codePointAt(0))
    .filter((code) => code >= 0x1f1e6 && code <= 0x1f1ff)
    .map((code) => String.fromCharCode(code - 0x1f1e6 + 65))
    .join("");
  return letters.length === 2 ? `1${letters}` : `2${char}`;
}

export function emojiData() {
  const source = JSON.parse(
    readFileSync(installed.resolve("@emoji-mart/data/sets/15/native.json"), "utf8"),
  );
  const seen = new Set();
  const categories = source.categories.map((category) => {
    const name = CATEGORY_NAMES[category.id];
    if (!name) throw new Error(`No name for the category "${category.id}"`);
    const rows = category.emojis.map((id) => {
      const emoji = source.emojis[id];
      const [plain, ...tones] = emoji.skins.map((skin) => skin.native);
      if (seen.has(plain)) throw new Error(`${plain} is listed twice`);
      seen.add(plain);
      if (tones.length !== 0 && tones.length !== 5)
        throw new Error(`${id} has ${tones.length} skin tones, not 5`);
      // Words the id and the name do not already say, to search by.
      const said = new Set(`${id} ${emoji.name}`.toLowerCase().split(/[^a-z0-9+]+/));
      const keywords = [
        ...new Set(emoji.keywords.map((word) => word.toLowerCase().trim()).filter(Boolean)),
      ].filter((word) => !said.has(word));
      const row = [plain, id, emoji.name, keywords.join(" ")];
      if (tones.length) row.push(tones);
      return row;
    });
    if (category.id === "flags")
      rows.sort((a, b) => (flagPlace(a) < flagPlace(b) ? -1 : flagPlace(a) > flagPlace(b) ? 1 : 0));
    return [category.id, name, rows];
  });
  const ids = new Set(Object.keys(source.emojis));
  const aliases = Object.fromEntries(
    Object.entries(source.aliases)
      .filter(([alias, id]) => ids.has(id) && !ids.has(alias))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  // One emoji to a line, so a new version of the data reads as a diff.
  const lines = ["{", '  "categories": ['];
  categories.forEach(([id, name, rows], c) => {
    lines.push(`    [${JSON.stringify(id)}, ${JSON.stringify(name)}, [`);
    rows.forEach((row, r) =>
      lines.push(`      ${JSON.stringify(row)}${r === rows.length - 1 ? "" : ","}`),
    );
    lines.push(`    ]]${c === categories.length - 1 ? "" : ","}`);
  });
  lines.push("  ],", `  "aliases": ${JSON.stringify(aliases)}`, "}", "");
  return lines.join("\n");
}

/**
 * Each name Slack gives a reaction and the emoji it stands for: every
 * shortcode, then every other name such as thumbsup for +1, and the skin
 * tones of those that have them, skin-tone-2 to skin-tone-6 in that order.
 * The server reads it to bring reactions in from a Slack export and to name
 * them in one it writes, without the picker's table and its keywords.
 */
export function slackEmoji() {
  const data = JSON.parse(emojiData());
  const names = [];
  const tones = [];
  for (const [, , rows] of data.categories)
    for (const [plain, id, , , skins] of rows) {
      names.push([id, plain]);
      if (skins) tones.push([id, skins]);
    }
  const byId = new Map(names);
  const tonesById = new Map(tones);
  for (const [alias, id] of Object.entries(data.aliases)) {
    names.push([alias, byId.get(id)]);
    if (tonesById.has(id)) tones.push([alias, tonesById.get(id)]);
  }
  const block = (entries) =>
    entries.map(([key, value], i) => {
      const comma = i === entries.length - 1 ? "" : ",";
      return `    ${JSON.stringify(key)}: ${JSON.stringify(value)}${comma}`;
    });
  return [
    "{",
    '  "names": {',
    ...block(names),
    "  },",
    '  "tones": {',
    ...block(tones),
    "  }",
    "}",
    "",
  ].join("\n");
}

const fontPackage = () => dirname(installed.resolve("@fontsource/noto-color-emoji/package.json"));

/** A WOFF2 font's tables, each with its directory entry and its stored bytes. */
export function woff2Tables(font) {
  if (font.toString("latin1", 0, 4) !== "wOF2") throw new Error("Not a WOFF2 font");
  if (font.readUInt32BE(28) || font.readUInt32BE(40))
    throw new Error("The font carries metadata or private data, which this does not copy");
  const count = font.readUInt16BE(12);
  let at = 48;
  const number = () => {
    let value = 0;
    for (;;) {
      const byte = font[at++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  const entries = [];
  for (let i = 0; i < count; i++) {
    const start = at;
    const flags = font[at++];
    const known = flags & 0x3f;
    let tag = KNOWN_TAGS[known];
    if (known === 63) {
      tag = font.toString("latin1", at, at + 4);
      at += 4;
    }
    const length = number();
    // glyf and loca are stored transformed unless marked otherwise; the rest the other way round.
    const transformed = tag === "glyf" || tag === "loca" ? flags >> 6 === 0 : flags >> 6 !== 0;
    entries.push({
      tag,
      length,
      stored: transformed ? number() : length,
      entry: font.subarray(start, at),
    });
  }
  const data = brotliDecompressSync(font.subarray(at, at + font.readUInt32BE(20)));
  let offset = 0;
  for (const entry of entries) {
    entry.data = data.subarray(offset, offset + entry.stored);
    offset += entry.stored;
  }
  if (offset !== data.length) throw new Error("The font's tables do not add up to its data");
  return entries;
}

/**
 * The slices @fontsource/noto-color-emoji cuts the emoji into, in its order:
 * each one's number and the characters it is for.
 */
function emojiSliceRanges() {
  const css = readFileSync(join(fontPackage(), "index.css"), "utf8");
  const slices = [];
  for (const [, name, ranges] of css.matchAll(
    /\/\* noto-color-emoji-\[(\d+)\]-400-normal \*\/[^}]*?unicode-range: ([^;]+);/g,
  )) {
    const codes = new Set();
    for (const range of ranges.split(",")) {
      const [from, to = from] = range.trim().slice(2).split("-");
      for (let code = parseInt(from, 16); code <= parseInt(to, 16); code++) codes.add(code);
    }
    slices.push({ name, codes: [...codes].sort((a, b) => a - b) });
  }
  if (slices.length === 0) throw new Error("Found no slices in the font package");
  return slices;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The whole font as the package ships it, packed as WOFF (version 1). */
const emojiSource = () =>
  readFileSync(join(fontPackage(), "files/noto-color-emoji-emoji-400-normal.woff"));

let slicesMade;
/**
 * Noto Color Emoji as one file holds every glyph twice: as layered vectors
 * (COLR), which Chromium and Firefox draw, and as SVG, which only Safari and
 * Firefox do and which is four fifths of the file. Safari is left with the
 * device's own emoji (see emoji.css), so the SVG copy is dropped. What is left
 * is cut into the package's slices, so the first emoji fetches its slice
 * rather than 2 MB: each slice's number and its WOFF2.
 */
function emojiSlices() {
  if (slicesMade) return slicesMade;
  const { flavor, tables } = woffTables(emojiSource());
  if (!tables.some((table) => table.tag === "COLR")) throw new Error("The font has no COLR table");
  const whole = sfnt(
    flavor,
    tables.filter((table) => table.tag !== "SVG "),
  );
  slicesMade = emojiSliceRanges().map(({ name, codes }) => {
    const cut = sfntTables(subset(whole, codes));
    for (const tag of ["COLR", "CPAL"])
      if (!cut.tables.some((table) => table.tag === tag))
        throw new Error(`Slice ${name} came out with no ${tag} table`);
    return { name, font: woff2(cut.flavor, cut.tables) };
  });
  return slicesMade;
}

const MANIFEST = "packages/ui/fonts/noto-color-emoji.json";

/**
 * What the slices were cut from and with, and each one's hash, so the checks
 * can tell they are current without Python: a slice is current when its hash
 * is the one written, and the manifest when the package it names is the one
 * installed.
 */
function emojiManifest() {
  const { version } = JSON.parse(readFileSync(join(fontPackage(), "package.json"), "utf8"));
  return {
    font: `@fontsource/noto-color-emoji@${version}`,
    source: sha256(emojiSource()),
    fonttools: FONTTOOLS,
    slices: Object.fromEntries(emojiSlices().map(({ name, font }) => [name, sha256(font)])),
  };
}

function readManifest() {
  try {
    return JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
  } catch {
    return null;
  }
}

function manifestIsCurrent(file) {
  let written;
  try {
    written = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  const { version } = JSON.parse(readFileSync(join(fontPackage(), "package.json"), "utf8"));
  const names = emojiSliceRanges().map((slice) => slice.name);
  return (
    written.font === `@fontsource/noto-color-emoji@${version}` &&
    written.source === sha256(emojiSource()) &&
    written.fonttools === FONTTOOLS &&
    JSON.stringify(Object.keys(written.slices ?? {})) === JSON.stringify(names)
  );
}

function sliceIsCurrent(file, name) {
  try {
    return sha256(readFileSync(file)) === readManifest()?.slices?.[name];
  } catch {
    return false;
  }
}

/** Characters as a unicode-range value, wrapped to fit in the file. */
function unicodeRange(codes) {
  const ranges = [];
  for (let i = 0; i < codes.length; i++) {
    const from = codes[i];
    while (codes[i + 1] === codes[i] + 1) i++;
    const hex = (code) => code.toString(16);
    ranges.push(from === codes[i] ? `U+${hex(from)}` : `U+${hex(from)}-${hex(codes[i])}`);
  }
  const lines = [];
  for (let line = "", i = 0; i <= ranges.length; i++) {
    const next = ranges[i];
    if (next === undefined || line.length + next.length + 2 > 76) {
      lines.push(`        ${line}${next === undefined ? ";" : ","}`);
      line = "";
    }
    if (next !== undefined) line += (line ? ", " : "") + next;
  }
  return lines.join("\n");
}

export function emojiCss() {
  const { version } = JSON.parse(readFileSync(join(fontPackage(), "package.json"), "utf8"));
  const faces = emojiSliceRanges().map(
    ({ name, codes }) => `  @font-face {
    font-family: "Noto Color Emoji";
    font-display: block;
    src: url("../fonts/noto-color-emoji-${name}.woff2") format("woff2");
    unicode-range:
${unicodeRange(codes)}
  }`,
  );
  return `/*
 * Noto Color Emoji ${version}, written by scripts/generate-emoji.mjs: do not edit.
 *
 * Bundled, so emoji look the same on every device and with no internet. Its
 * glyphs are layered vectors (COLRv1), which Safari cannot draw: it is left
 * with the emoji of the device it runs on, and so is any browser that cannot
 * say it draws them. The font is cut into slices, each fetched only for the
 * characters in its range; where ranges overlap, the face written last is
 * tried first, so the common emoji come from slice 9 alone. Emoji stay hidden
 * until theirs arrives, rather than showing in the device's own and then
 * changing.
 */
@supports (font-tech(color-COLRv1)) {
${faces.join("\n\n")}
}
`;
}

const text = (write) => ({
  write,
  current: (file, wanted) => {
    try {
      return readFileSync(file, "utf8").replace(/\r\n/g, "\n") === wanted;
    } catch {
      return false;
    }
  },
});

export const OUTPUTS = {
  "packages/ui/src/lib/emojiData.json": text(emojiData),
  "packages/ui/src/emoji.css": text(emojiCss),
  "packages/server/src/import/slackEmoji.json": text(slackEmoji),
  "packages/ui/fonts/OFL.txt": text(() =>
    readFileSync(join(fontPackage(), "LICENSE"), "utf8").replace(/\r\n/g, "\n"),
  ),
  ...Object.fromEntries(
    emojiSliceRanges().map(({ name }) => [
      `packages/ui/fonts/noto-color-emoji-${name}.woff2`,
      {
        write: () => emojiSlices().find((slice) => slice.name === name).font,
        current: (file) => sliceIsCurrent(file, name),
      },
    ]),
  ),
  // After the slices, whose hashes it keeps.
  [MANIFEST]: {
    write: () => `${JSON.stringify(emojiManifest(), null, 2)}\n`,
    current: (file) => manifestIsCurrent(file),
  },
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes("--check");
  let stale = false;
  for (const [path, output] of Object.entries(OUTPUTS)) {
    const file = join(root, path);
    if (check) {
      const wanted = output.current.length > 1 ? output.write() : undefined;
      if (output.current(file, wanted)) continue;
      console.error(`${path} is out of date. Run: node scripts/generate-emoji.mjs`);
      stale = true;
      continue;
    }
    const content = output.write();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    console.log(`Wrote ${path}: ${(Buffer.byteLength(content) / 1000).toFixed(1)} kB`);
  }
  if (stale) process.exit(1);
}
