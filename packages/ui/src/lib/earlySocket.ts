/**
 * The socket a browser's page starts opening before the app's code has run:
 * first-paint.js opens it to the address kept here, saying nothing on it, and
 * the app signs in on it as on one of its own.
 */
export const EARLY_SOCKET_KEY = "ownbase-early-socket";

/**
 * A server ends a socket that has said nothing for ten seconds, so one from a
 * page older than this is not used: it could end just as the app speaks.
 */
const EARLY_FOR_MS = 8_000;

const socketUrl = (serverUrl: string) => serverUrl.replace(/^http/, "ws") + "/ws";

/**
 * Safari's engine, which every browser on an iPhone uses, opens no early
 * socket: timed in the iPhone simulator, it was sooner in only half the
 * openings, though in most on a Mac. It is the one engine that reports
 * pinches as GestureEvents.
 */
const isWebKit = () => "GestureEvent" in globalThis;

/** Keeps the address of the workspace open now for the page's next opening, or none. */
export function keepEarlySocket(serverUrl: string | null): void {
  try {
    if (serverUrl && !isWebKit()) localStorage.setItem(EARLY_SOCKET_KEY, socketUrl(serverUrl));
    else localStorage.removeItem(EARLY_SOCKET_KEY);
  } catch {
    // Storage refused: the next opening connects once the app runs.
  }
}

/** The page's early socket, once, if it goes to this server and is still good. */
export function takeEarlySocket(serverUrl: string): WebSocket | null {
  const page = globalThis as { ownbaseEarlySocket?: WebSocket };
  const early = page.ownbaseEarlySocket;
  delete page.ownbaseEarlySocket;
  if (!early) return null;
  if (
    early.url === socketUrl(serverUrl) &&
    early.readyState <= WebSocket.OPEN &&
    performance.now() < EARLY_FOR_MS
  )
    return early;
  early.close();
  return null;
}
