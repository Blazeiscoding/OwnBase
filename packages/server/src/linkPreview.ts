import { readConversationHash } from "@ownbase/protocol";
import { getFromUrl, type OutboundOptions } from "./outbound.js";
import { imageSize, imageTypeOf, type ImageType } from "./imageSize.js";

/**
 * Link previews (E2): what a web page a message links to says about itself.
 *
 * The server reads the page, not the readers' devices, so nobody's address
 * reaches a site because someone else posted its link, and the picture comes
 * from the server too. Every request goes through the outbound guard with no
 * exception for private addresses, whatever `--allow-private-hooks` says: an
 * admin chose to let apps reach the network, but anyone can post a link, and a
 * preview of a router's admin page is exactly what the guard is for. Each
 * redirect is checked again, the page and the picture have size and time
 * limits, and the server never decodes a picture: it keeps one whose first
 * bytes say PNG, JPEG, WebP or GIF and whose header gives a sane size.
 */

/** How many links in one message get a preview, first ones first. */
const MAX_PREVIEWS = 3;
/** The most of a page read; its head is near the start. */
const PAGE_BYTES = 512 * 1024;
/**
 * The largest picture kept. It is stored with the message and the server cannot
 * shrink one, and the 1200-pixel JPEGs pages name for previews run to several
 * hundred KB.
 */
export const PREVIEW_IMAGE_BYTES = 1024 * 1024;
/** Pixels on either side a kept picture may claim, and in all. */
const IMAGE_SIDE = 8000;
const IMAGE_PIXELS = 40_000_000;
const TIMEOUT_MS = 5000;

const LIMITS = { title: 200, description: 300, siteName: 80 };

type PreviewImageType = ImageType;

export interface FetchedPreview {
  /** The address as the message has it. */
  url: string;
  title: string;
  description: string;
  siteName: string;
  image: { bytes: Buffer; type: PreviewImageType; width: number; height: number } | null;
}

/** What `fetchLinkPreview` takes besides the address; tests replace the guard's check. */
export type PreviewFetchOptions = Pick<OutboundOptions, "signal" | "blocked" | "timeoutMs">;

// The client's own grammar (Mrkdwn.tsx): Slack's <url|label> and <url>, and
// bare addresses. Code is not linked there, so it is skipped here.
const LINK_RE = /<(https?:\/\/[^\s|<>]+)(?:\|[^<>\n]+)?>|(https?:\/\/[^\s<>]+)/g;

/**
 * The addresses in a message's words that get a preview, at most
 * `MAX_PREVIEWS`, each once. Code blocks and inline code are left out, as
 * are addresses with a user name or password in them and links to a
 * conversation or message in a workspace, which the app opens itself.
 */
export function previewLinks(text: string): string[] {
  const prose = text
    .split("```")
    .filter((_, i) => i % 2 === 0)
    .join(" ")
    .replace(/`[^`\n]+`/g, " ");
  const found: string[] = [];
  for (const m of prose.matchAll(LINK_RE)) {
    const url = m[1] ?? trimTrailing(m[2]!);
    if (found.includes(url) || !previewable(url)) continue;
    found.push(url);
    if (found.length === MAX_PREVIEWS) break;
  }
  return found;
}

/** Punctuation that ends a sentence rather than an address, and an unpaired ")". */
function trimTrailing(url: string): string {
  let out = url;
  for (;;) {
    const last = out.at(-1);
    if (last && ".,;:!?'\"*_~".includes(last)) out = out.slice(0, -1);
    else if (last === ")" && count(out, "(") < count(out, ")")) out = out.slice(0, -1);
    else return out;
  }
}

const count = (s: string, c: string) => s.split(c).length - 1;

function previewable(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  if (readConversationHash(parsed.hash)) return false;
  return parsed.hostname.length > 0;
}

/** What a page's head says about it, before any picture is fetched. */
export interface PageSummary {
  title: string;
  description: string;
  siteName: string;
  imageUrl: string | null;
}

/**
 * Reads Open Graph, then Twitter, then plain `<title>` and description data
 * from a page's HTML. Null when it has neither a title nor a description,
 * since a preview of nothing helps nobody.
 */
export function readPage(html: string, pageUrl: string): PageSummary | null {
  const end = html.search(/<\/head\s*>/i);
  const head = end === -1 ? html : html.slice(0, end);
  const meta = new Map<string, string>();
  for (const tag of tags(head, "meta")) {
    const attrs = attributes(tag);
    const key = decodeEntities(attrs.get("property") ?? attrs.get("name") ?? "").toLowerCase();
    const value = attrs.get("content");
    if (key && value !== undefined && !meta.has(key)) meta.set(key, value);
  }
  const titleTag = titleText(head);
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = clean(meta.get(key) ?? "");
      if (value) return value;
    }
    return "";
  };
  const title = cut(pick("og:title", "twitter:title") || clean(titleTag), LIMITS.title);
  const description = cut(
    pick("og:description", "twitter:description", "description"),
    LIMITS.description,
  );
  if (!title && !description) return null;
  let host = "";
  try {
    host = new URL(pageUrl).hostname.replace(/^www\./, "");
  } catch {
    // An address that does not parse names no site.
  }
  const siteName = cut(pick("og:site_name", "application-name") || host, LIMITS.siteName);
  const image = pick(
    "og:image:secure_url",
    "og:image",
    "og:image:url",
    "twitter:image",
    "twitter:image:src",
  );
  return { title, description, siteName, imageUrl: image ? absolute(image, pageUrl) : null };
}

/*
 * The page is a stranger's, up to PAGE_BYTES long, and is read on the main
 * thread. So nothing below scans it with a regex that can start over at every
 * character: `<meta\b[^>]*>` over a head of `<meta ` with no `>` took 17 s on
 * 512 KB. Each scanner here looks at a character a bounded number of times.
 */

/**
 * The text of each `<name ...>` tag in `html`, from its `<` to the first `>`,
 * as `/<name\b[^>]*>/gi` matches them.
 */
function* tags(html: string, name: string): Generator<string> {
  const start = new RegExp(`<${name}\\b`, "gi");
  for (;;) {
    const m = start.exec(html);
    if (!m) return;
    const end = html.indexOf(">", start.lastIndex);
    // With no `>` after this tag, no later tag has one either.
    if (end === -1) return;
    yield html.slice(m.index, end + 1);
    start.lastIndex = end + 1;
  }
}

/** The words of the first `<title>`, as `/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i` finds them. */
function titleText(head: string): string {
  const open = /<title\b/i.exec(head);
  if (!open) return "";
  const from = head.indexOf(">", open.index);
  if (from === -1) return "";
  const close = /<\/title\s*>/gi;
  close.lastIndex = from + 1;
  const m = close.exec(head);
  // With no end after the first title, none comes after a later one either.
  return m ? head.slice(from + 1, m.index) : "";
}

const isNameStart = (c: number) =>
  (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 58; // a-z A-Z _ :
const isNameChar = (c: number) => isNameStart(c) || (c >= 48 && c <= 57) || c === 45 || c === 46; // 0-9 - .
/** What `\s` matches, one character at a time. */
const isSpace = (c: number) =>
  c === 32 || (c >= 9 && c <= 13) || (c > 127 && /\s/.test(String.fromCharCode(c)));
/** What may not be in an unquoted value: space, quotes, `=`, `<`, `>` and backtick. */
const endsUnquoted = (c: number) =>
  isSpace(c) || c === 34 || c === 39 || c === 61 || c === 60 || c === 62 || c === 96;

/**
 * A tag's attributes as the page wrote them, the first of each name. Entities
 * are left for clean(), which decodes every value once: decoded here too, a
 * page writing about `&lt;b&gt;` would show `<b>`.
 */
function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  const n = tag.length;
  // Where each quote next appears is remembered, so a run of unclosed quotes
  // does not search to the end once for each.
  const nextQuote: Record<number, number> = { 34: -2, 39: -2 };
  let i = 0;
  while (i < n) {
    if (!isNameStart(tag.charCodeAt(i))) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && isNameChar(tag.charCodeAt(j))) j++;
    const name = tag.slice(i, j);
    // Whatever follows, the scan goes on after the name, never inside it.
    i = j;
    let k = j;
    while (k < n && isSpace(tag.charCodeAt(k))) k++;
    if (tag.charCodeAt(k) !== 61) continue; // =
    k++;
    while (k < n && isSpace(tag.charCodeAt(k))) k++;
    const q = tag.charCodeAt(k);
    let value: string;
    if (q === 34 || q === 39) {
      if (nextQuote[q]! !== -1 && nextQuote[q]! <= k) nextQuote[q] = tag.indexOf(tag[k]!, k + 1);
      const close = nextQuote[q]!;
      if (close === -1) continue;
      value = tag.slice(k + 1, close);
      i = close + 1;
    } else {
      let e = k;
      while (e < n && !endsUnquoted(tag.charCodeAt(e))) e++;
      if (e === k) continue;
      value = tag.slice(k, e);
      i = e;
    }
    const key = name.toLowerCase();
    if (!out.has(key)) out.set(key, value);
  }
  return out;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
  middot: "·",
  bull: "•",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** One line of plain text: tags, control characters and runs of spaces gone. */
function clean(text: string): string {
  return decodeEntities(withoutTags(text))
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Each `<...>` as one space, as `text.replace(/<[^>]*>/g, " ")` would have it. */
function withoutTags(text: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const lt = text.indexOf("<", i);
    if (lt === -1) break;
    const gt = text.indexOf(">", lt + 1);
    // With no `>` after this `<`, none comes after a later one either.
    if (gt === -1) break;
    out += `${text.slice(i, lt)} `;
    i = gt + 1;
  }
  return out + text.slice(i);
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function absolute(url: string, base: string): string | null {
  try {
    const resolved = new URL(url, base);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.toString()
      : null;
  } catch {
    return null;
  }
}

/** The text of an HTML page, in the character set it says it uses. */
function decodePage(body: Buffer, contentType: string): string {
  const declared =
    /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(body.subarray(0, 4096).toString("latin1"))?.[1];
  if (declared) {
    try {
      return new TextDecoder(declared).decode(body);
    } catch {
      // A label TextDecoder does not know: read it as UTF-8, as browsers mostly do.
    }
  }
  return new TextDecoder("utf-8").decode(body);
}

/**
 * Fetches one link's preview, or null when there is nothing to show: the page
 * cannot be reached through the guard, does not answer with HTML, or says
 * nothing about itself. A picture that cannot be kept leaves the preview
 * without one rather than without a preview.
 */
export async function fetchLinkPreview(
  url: string,
  opts: PreviewFetchOptions = {},
): Promise<FetchedPreview | null> {
  let page;
  try {
    page = await getFromUrl(url, {
      ...opts,
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      maxBytes: PAGE_BYTES,
      truncate: true,
      timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
      maxRedirects: 3,
    });
  } catch {
    return null;
  }
  if (page.status < 200 || page.status > 299) return null;
  const type = page.contentType.split(";")[0]!.trim().toLowerCase();
  if (type !== "text/html" && type !== "application/xhtml+xml") return null;
  const summary = readPage(decodePage(page.body, page.contentType), page.url);
  if (!summary) return null;
  return {
    url,
    title: summary.title,
    description: summary.description,
    siteName: summary.siteName,
    image: summary.imageUrl ? await fetchImage(summary.imageUrl, opts) : null,
  };
}

async function fetchImage(
  url: string,
  opts: PreviewFetchOptions,
): Promise<FetchedPreview["image"]> {
  let res;
  try {
    res = await getFromUrl(url, {
      ...opts,
      accept: "image/png,image/jpeg,image/webp,image/gif;q=0.9",
      maxBytes: PREVIEW_IMAGE_BYTES,
      timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
      maxRedirects: 3,
    });
  } catch {
    return null;
  }
  if (res.status < 200 || res.status > 299) return null;
  const type = imageTypeOf(res.body);
  const size = type ? imageSize(res.body) : null;
  if (!type || !size) return null;
  const { width, height } = size;
  if (width < 1 || height < 1 || width > IMAGE_SIDE || height > IMAGE_SIDE) return null;
  if (width * height > IMAGE_PIXELS) return null;
  return { bytes: res.body, type, width, height };
}
