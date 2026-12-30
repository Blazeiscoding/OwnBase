import { playsInline, type FileMeta } from "@ownbase/protocol";

/** How much of a text file is shown in place: its first 64 KiB. */
export const TEXT_PREVIEW_BYTES = 64 * 1024;
/** The longest text file "Show all" shows whole; a longer one is downloaded. */
export const TEXT_SHOW_ALL_BYTES = 1024 * 1024;
/**
 * The largest video fetched whole to play, where the page may not stream it
 * from the server: in a browser, a workspace other than the page's own; in the
 * desktop app, a server too old to give a video an address.
 */
export const VIDEO_WHOLE_BYTES = 48 * 1024 * 1024;
/** The largest PDF opened in place. A server that sends no pieces has it fetched whole. */
export const PDF_WHOLE_BYTES = 32 * 1024 * 1024;
/** A PDF over this is read in pieces, as its pages need them; a smaller one arrives soon enough whole. */
export const PDF_PIECES_BYTES = 2 * 1024 * 1024;

/** Kinds that are pages or drawings; shown in place never, not even as text. */
const NEVER = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml)$/;
const NEVER_NAME = /\.(html?|xhtml|svgz?)$/i;
const TEXT_TYPES = new Set([
  "application/json",
  "application/x-ndjson",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/javascript",
  "application/x-sh",
  "application/sql",
]);
/** Text by its name, where its type says nothing (empty, octet-stream) or says text. */
const TEXT_NAME =
  /\.(txt|text|md|markdown|csv|tsv|log|json|ndjson|ya?ml|toml|ini|cfg|conf|xml|ts|tsx|js|jsx|mjs|cjs|py|rb|rs|go|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|sql|css|scss|diff|patch)$/i;

const baseType = (mime: string) => mime.split(";")[0]!.trim().toLowerCase();

/** Whether a file's start is shown in place as plain text. */
function showsAsText(file: Pick<FileMeta, "mime" | "name">): boolean {
  const type = baseType(file.mime);
  if (NEVER.test(type) || NEVER_NAME.test(file.name)) return false;
  if (type.startsWith("text/") || TEXT_TYPES.has(type)) return true;
  return (type === "" || type === "application/octet-stream") && TEXT_NAME.test(file.name);
}

/** Whether a file is a PDF: by its type, or by its name where the type says nothing. */
function isPdf(file: Pick<FileMeta, "mime" | "name">): boolean {
  const type = baseType(file.mime);
  if (type === "application/pdf") return true;
  return (type === "" || type === "application/octet-stream") && /\.pdf$/i.test(file.name);
}

/** How a file that is not a picture or a sound is shown in a message, beyond its download card. */
export function previewKindOf(
  file: Pick<FileMeta, "mime" | "name">,
): "video" | "text" | "pdf" | null {
  if (playsInline(file.mime)) return "video";
  if (isPdf(file)) return "pdf";
  return showsAsText(file) ? "text" : null;
}

/**
 * Whether a video at `serverUrl` may play by its address on this page. A
 * browser's policy lets media load from the page's own origin and from object
 * URLs only, so a workspace on another origin plays it fetched whole instead.
 * The desktop app has a way of its own (`Platform.allowVideo`).
 */
export function streamsFrom(serverUrl: string): boolean {
  if (typeof location === "undefined" || location.origin === "null") return false;
  try {
    return new URL(serverUrl, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

/** Whether these bytes look like text: no NUL byte, which text files never hold. */
export const looksLikeText = (bytes: Uint8Array): boolean => !bytes.includes(0);
