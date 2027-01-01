import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/**
 * How the browser client's files are cached (REV-13). The build names every
 * file under `assets/` after a hash of its content, so a new build is a new
 * name: a browser keeps those for a year without asking again. Anything else,
 * the page above all, names the current build's files, so a browser asks
 * about it every time and is answered 304 while it has not changed.
 */
const ASSETS_DIR = "assets";
export const HASHED_ASSET_CACHE = "public, max-age=31536000, immutable";
export const REVALIDATED_CACHE = "no-cache";

export function webCacheControl(root: string, file: string): string {
  const [top, ...rest] = relative(resolve(root), resolve(file)).split(sep);
  return top === ASSETS_DIR && rest.length > 0 ? HASHED_ASSET_CACHE : REVALIDATED_CACHE;
}

/**
 * Whether a request no file answered was for one of the build's files rather
 * than a page. Those get a 404, not the page: a chunk from a build that has
 * since been replaced would otherwise arrive as HTML and fail as a script.
 */
export function isMissingAsset(url: string): boolean {
  return url.startsWith(`/${ASSETS_DIR}/`);
}

/**
 * Which browser client `root` holds: the hash of the files its build was made
 * from, as the build wrote it into `build.json`. Sent in the socket's first
 * message, so a tab opened before an update can tell the files it loads later
 * are gone and offer a reload. Null without a client, or with one built
 * without that file (from source, or by hand). Read once at start: the
 * client's files change only with the server's, which then restarts.
 */
export function servedWebBuild(root: string | undefined): string | null {
  if (!root) return null;
  try {
    const { inputs } = JSON.parse(readFileSync(join(root, "build.json"), "utf8")) as {
      inputs?: unknown;
    };
    return typeof inputs === "string" && inputs.length > 0 && inputs.length <= 128 ? inputs : null;
  } catch {
    return null;
  }
}
