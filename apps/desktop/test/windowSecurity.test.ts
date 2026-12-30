import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import type { Session, WebContents } from "electron";
import { rendererUrlTrust } from "../src/main/ipcBoundary.js";
import { VideoAddresses, guardWindow } from "../src/main/windowSecurity.js";

/**
 * The renderer's sandbox boundary: a permission is granted only to the main
 * window's own page, in its top frame, and only one the app needs.
 */
const PAGE = "file:///opt/OwnBase/resources/app.asar/out/renderer/index.html";

it("grants the app's own page only the permissions it needs", () => {
  type RequestHandler = Parameters<Session["setPermissionRequestHandler"]>[0] & {};
  type CheckHandler = Parameters<Session["setPermissionCheckHandler"]>[0] & {};
  let onRequest: RequestHandler | undefined;
  let onCheck: CheckHandler | undefined;
  const session = {
    setPermissionRequestHandler: (handler: RequestHandler) => (onRequest = handler),
    setPermissionCheckHandler: (handler: CheckHandler) => (onCheck = handler),
    setDisplayMediaRequestHandler: () => {},
  } as unknown as Session;
  const page = { getURL: () => `${PAGE}#/w/1`, on: () => {} } as unknown as WebContents;
  const other = { getURL: () => PAGE, on: () => {} } as unknown as WebContents;
  guardWindow(session, page, {
    window: () => page,
    trusted: rendererUrlTrust(PAGE),
    systemPicker: false,
    takeScreenChoice: () => null,
    shareableSources: async () => [],
  });

  const asked = (
    contents: WebContents,
    permission: string,
    requestingUrl: string,
    isMainFrame = true,
  ) => {
    let granted: boolean | undefined;
    onRequest!(contents, permission as "media", (answer) => (granted = answer), {
      requestingUrl,
      isMainFrame,
    } as Parameters<RequestHandler>[3]);
    return granted;
  };
  expect(asked(page, "media", `${PAGE}#/w/1`)).toBe(true);
  expect(asked(page, "notifications", PAGE)).toBe(true);
  // Another window, a frame inside the page, another page, a permission not needed.
  expect(asked(other, "media", PAGE)).toBe(false);
  expect(asked(page, "media", PAGE, false)).toBe(false);
  expect(asked(page, "media", "https://example.com/")).toBe(false);
  expect(asked(page, "geolocation", PAGE)).toBe(false);

  // A check without an address is judged by the page the contents show.
  const checked = (contents: WebContents, permission: string) =>
    onCheck!(contents, permission as "media", "", {} as Parameters<CheckHandler>[3]);
  expect(checked(page, "fullscreen")).toBe(true);
  expect(checked(other, "fullscreen")).toBe(false);
  expect(checked(page, "clipboard-read")).toBe(false);
});

/**
 * The page's own policy lets media load over http and https, so this is all
 * that keeps markup in the page from playing something from anywhere. That
 * the real app has it on every session is tested in tests/e2e/desktop.spec.ts.
 */
describe("which addresses a video may play from", () => {
  /** A session's requests, answered as Electron would by the listener set on it. */
  function guarded(videos: VideoAddresses) {
    type Listener = (
      details: { url: string },
      answer: (response: { cancel?: boolean }) => void,
    ) => void;
    let listener: Listener | undefined;
    let filter: { urls: string[]; types?: string[] } | undefined;
    videos.guard({
      webRequest: {
        onBeforeRequest: (given: typeof filter, set: Listener) => {
          filter = given;
          listener = set;
        },
      },
    } as unknown as Session);
    const loads = (url: string) => {
      let cancelled: boolean | undefined;
      listener!({ url }, ({ cancel }) => (cancelled = cancel));
      return cancelled === false;
    };
    return { filter: filter!, loads };
  }
  const video = (n: number, host = "https://chat.example.com") =>
    `${host}/api/files/01J${n}?media=${n.toString(16).padStart(64, "0")}`;

  it("lets through only what was handed over, exactly as it was, in every session", () => {
    const videos = new VideoAddresses();
    const { filter, loads } = guarded(videos);
    expect(filter).toEqual({ urls: ["http://*/*", "https://*/*"], types: ["media"] });
    expect(loads(video(1))).toBe(false);

    // Two workspaces side by side, one below a path and on plain http.
    const other = video(2, "http://192.168.1.4:8543/team");
    expect(videos.allow(video(1))).toBe(video(1));
    expect(videos.allow(other)).toBe(other);
    expect(loads(video(1))).toBe(true);
    expect(loads(other)).toBe(true);
    expect(guarded(videos).loads(video(1))).toBe(true);

    for (const url of [
      "https://elsewhere.example/film.mp4", // where a redirect might lead
      `${video(1)}&to=someone`,
      `${video(1)}#t=5`,
      video(1).replace("https:", "http:"),
      video(1).replace("chat.example.com", "chat.example.com:8443"),
      video(1).replace("/01J1", "/01J2"),
      video(1).slice(0, -1),
    ])
      expect(loads(url), url).toBe(false);
  });

  it("keeps the 256 used last, so a video still playing is not the one to go", () => {
    const videos = new VideoAddresses();
    const { loads } = guarded(videos);
    for (let n = 0; n < 256; n++) videos.allow(video(n));
    // The first is still asking for its pieces; the second is not.
    expect(loads(video(0))).toBe(true);
    videos.allow(video(256));
    expect(loads(video(0))).toBe(true);
    expect(loads(video(1))).toBe(false);
    expect(loads(video(256))).toBe(true);
  });

  it("is the app's only use of webRequest, which holds one listener a session", () => {
    const root = new URL("../src/", import.meta.url);
    const using = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .flatMap((file) =>
        Array.from(
          readFileSync(new URL(file.replaceAll("\\", "/"), root), "utf8").matchAll(
            /\bwebRequest\b.*/g,
          ),
          () => file.replaceAll("\\", "/"),
        ),
      );
    expect(using).toEqual(["main/windowSecurity.ts"]);
  });
});
