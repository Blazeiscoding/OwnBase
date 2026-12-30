// Puts the theme, density and text size chosen on this device on the page
// before it is first painted, so a page whose chosen theme is not the
// device's does not show the other one first. packages/ui/src/lib/appearance.ts
// keeps the copy read here whenever the choice is applied. With none, the page
// follows the device, as "system" does in theme.css.
//
// A classic script from this origin, as the CSP allows, run from <head>
// before anything is drawn. It must never throw, whatever is stored. The same
// file is in apps/web/public and apps/desktop/src/renderer/public, which
// packages/ui/test/firstPaint.dom.test.ts checks.
(function () {
  var root = document.documentElement;
  var theme = "system";
  var density = "comfortable";
  var textSize = "default";
  try {
    var saved = JSON.parse(localStorage.getItem("ownbase-first-paint") || "null");
    if (saved && (saved.theme === "dark" || saved.theme === "light")) theme = saved.theme;
    if (saved && saved.density === "compact") density = "compact";
    if (saved && /^(smaller|larger|largest)$/.test(saved.textSize)) textSize = saved.textSize;
  } catch (error) {
    // Unreadable, or storage refused: the device's theme, as with nothing kept.
  }
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-density", density);
  root.setAttribute("data-text-size", textSize);
  // The browser's own bars, on a phone or an installed app, in the same theme.
  var light =
    theme === "light" ||
    (theme === "system" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: light)").matches);
  var bar = document.querySelector('meta[name="theme-color"]');
  if (bar) bar.setAttribute("content", light ? "#e9e9ec" : "#111115");
  // The workspace last open here starts connecting now, not once the app's code
  // has run (packages/ui/src/lib/earlySocket.ts). Nothing is said on it:
  // the app signs in. The desktop app keeps no address, so opens none.
  try {
    var address = localStorage.getItem("ownbase-early-socket");
    if (address) window.ownbaseEarlySocket = new WebSocket(address);
  } catch (error) {
    // Refused: the app opens its own.
  }
})();
