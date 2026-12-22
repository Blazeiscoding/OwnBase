import { expect, it } from "vitest";
import type { Session, WebContents } from "electron";
import { rendererUrlTrust } from "../src/main/ipcBoundary.js";
import { guardWindow } from "../src/main/windowSecurity.js";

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
