// The docs' theme, set before the page paints so a saved choice never
// flashes the other one. Loaded in <head> without defer, so it is kept to a
// few lines; docs.js shows the switch and saves the choice. With nothing
// saved, or storage blocked, the page follows the device (docs.css).
try {
  const theme = localStorage.getItem("ownbase-docs-theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {}
