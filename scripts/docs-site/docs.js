// The docs pages' script. scripts/generate-docs-site.mjs writes those pages
// and the search index this reads. It:
//
// - opens search from the header, Ctrl+K (Cmd+K on a Mac) or /, and searches
//   the index as you type, results grouped by page, arrow keys between them;
// - closes the guide picker on a click elsewhere or Esc;
// - shows the theme switch (Match this device, Light, Dark) and saves the
//   choice, which theme.js applies on the next page before it paints;
// - folds the sidebar away on a phone, so the page starts with words;
// - scrolls the sidebar's list, where it scrolls on its own, to this page;
// - marks, in On this page, the heading being read;
// - puts a Copy button on each code block;
// - sends a link to a heading this page lacks, such as /#guests, to the
//   page that has it, so an anchor from DEPLOYMENT.md keeps working here.
//
// A classic deferred script, like scene.js: the site's policy allows scripts
// from this origin only, and nothing here needs a module. Without it every
// page still reads and links; only search, the fold and copying go.
(() => {
  const body = document.body;
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  };

  let index;
  const load = () => {
    index ??= fetch(body.dataset.search)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then(({ pages, entries }) => ({
        pages,
        entries: entries.map(([page, id, title, text]) => ({
          page,
          id,
          title,
          text,
          lowTitle: title.toLowerCase(),
          lowText: text.toLowerCase(),
        })),
      }));
    index.catch(() => {
      index = undefined;
    });
    return index;
  };

  // An old anchor, such as one copied from DEPLOYMENT.md, on the wrong page.
  let wanted = "";
  try {
    wanted = decodeURIComponent(location.hash.slice(1));
  } catch {}
  if (wanted && !document.getElementById(wanted)) {
    load()
      .then(({ pages, entries }) => {
        const holds = (entry) => entry.id === wanted;
        const hit =
          entries.find((e) => holds(e) && pages[e.page].guide === body.dataset.guide) ??
          entries.find((e) => holds(e) && pages[e.page].guide === "hosting") ??
          entries.find(holds);
        if (hit) location.replace(`${pages[hit.page].url}#${encodeURIComponent(wanted)}`);
      })
      .catch(() => {});
  }

  // The guide picker closes like a menu.
  const picker = document.querySelector(".docs-pick");
  if (picker) {
    document.addEventListener("click", (event) => {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    });
    picker.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && picker.open) {
        picker.open = false;
        picker.querySelector("summary").focus();
      }
    });
  }

  // Match this device, Light or Dark, kept for the next page and visit.
  const themes = document.querySelector(".dh-theme");
  if (themes) {
    const root = document.documentElement;
    const buttons = [...themes.querySelectorAll("button")];
    const show = () => {
      const now = root.dataset.theme ?? "system";
      for (const button of buttons)
        button.setAttribute("aria-pressed", String(button.dataset.theme === now));
    };
    const apply = (choice) => {
      if (choice === "system") delete root.dataset.theme;
      else root.dataset.theme = choice;
      show();
    };
    themes.hidden = false;
    show();
    themes.addEventListener("click", (event) => {
      const choice = event.target.closest("button")?.dataset.theme;
      if (!choice) return;
      // Saved at once, so a page opened straight after the click has it.
      try {
        if (choice === "system") localStorage.removeItem("ownbase-docs-theme");
        else localStorage.setItem("ownbase-docs-theme", choice);
      } catch {}
      // A cross-fade where the browser has one and the reader allows motion.
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (document.startViewTransition && !calm) document.startViewTransition(() => apply(choice));
      else apply(choice);
    });
  }

  // On a phone the sidebar starts folded under its button; wider, the button
  // goes and the sidebar stays.
  const side = document.querySelector(".docs-side-body");
  const toggle = document.querySelector(".docs-nav-toggle");
  const nav = document.querySelector(".docs-nav");
  const narrow = matchMedia("(max-width: 860px)");
  if (side && toggle) {
    const fold = (folded) => {
      side.hidden = folded;
      toggle.setAttribute("aria-expanded", String(!folded));
    };
    const fit = () => {
      toggle.hidden = !narrow.matches;
      fold(narrow.matches);
    };
    fit();
    narrow.addEventListener("change", fit);
    toggle.addEventListener("click", () => fold(!side.hidden));
  }
  // The list scrolls inside its column: start it with this page's row in
  // view, a third of the way down, moving the list and never the page.
  // Again once the fonts are in, since they change how long titles wrap.
  const here = nav?.querySelector('a[aria-current="page"]');
  const showHere = () => {
    if (!here || nav.scrollHeight <= nav.clientHeight || !here.offsetParent) return;
    const box = nav.getBoundingClientRect();
    const row = here.getBoundingClientRect();
    if (row.top >= box.top && row.bottom <= box.bottom) return;
    nav.scrollTop += row.top - box.top - box.height / 3;
  };
  showHere();
  document.fonts?.ready.then(showHere);

  // On this page: the heading being read is the last one above a line a
  // little under the header.
  const tocLinks = [...document.querySelectorAll(".docs-toc ul a")];
  const headings = tocLinks
    .map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))))
    .filter(Boolean);
  if (headings.length) {
    let queued = false;
    const mark = () => {
      queued = false;
      const line = parseFloat(getComputedStyle(body).getPropertyValue("--head")) + 96;
      let at = -1;
      headings.forEach((heading, k) => {
        if (heading.getBoundingClientRect().top <= line) at = k;
      });
      // At the very bottom, the last heading, however short its section.
      if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2)
        at = headings.length - 1;
      tocLinks.forEach((link, k) => {
        if (k === at) link.setAttribute("aria-current", "true");
        else link.removeAttribute("aria-current");
      });
    };
    addEventListener(
      "scroll",
      () => {
        if (!queued) requestAnimationFrame(mark);
        queued = true;
      },
      { passive: true },
    );
    mark();
  }

  // Copy buttons on code blocks.
  const copyIcon =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>';
  const doneIcon =
    '<svg class="icon-done" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
  if (navigator.clipboard)
    for (const pre of document.querySelectorAll(".doc pre")) {
      const wrap = element("div", "code");
      pre.replaceWith(wrap);
      const button = element("button", "code-copy");
      button.type = "button";
      button.setAttribute("aria-label", "Copy");
      button.innerHTML = copyIcon;
      wrap.append(pre, button);
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(pre.innerText.replace(/\n$/, ""));
        } catch {
          return;
        }
        button.innerHTML = doneIcon;
        button.setAttribute("aria-label", "Copied");
        button.dataset.done = "";
        setTimeout(() => {
          button.innerHTML = copyIcon;
          button.setAttribute("aria-label", "Copy");
          delete button.dataset.done;
        }, 1500);
      });
    }

  // Search, in a dialog over the page.
  const dialog = document.querySelector("dialog.docs-search");
  const opener = document.querySelector(".dh-search");
  if (!dialog || !opener || !dialog.showModal) return;
  const input = dialog.querySelector("input");
  const status = dialog.querySelector(".docs-status");
  const results = dialog.querySelector(".docs-results");
  opener.hidden = false;
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgentData?.platform ?? navigator.platform);
  if (mac) opener.querySelector("kbd").textContent = "⌘K";

  const open = () => {
    if (dialog.open) return;
    dialog.showModal();
    input.select();
    load().catch(() => {});
  };
  opener.addEventListener("click", open);
  document.addEventListener("keydown", (event) => {
    const typing = event.target.closest?.("input, textarea, [contenteditable]");
    if ((event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (dialog.open) dialog.close();
      else open();
    } else if (event.key === "/" && !typing && !dialog.open) {
      event.preventDefault();
      open();
    }
  });
  // A click on the backdrop lands on the dialog itself, outside its box.
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    const inside =
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (!inside) dialog.close();
  });
  // A result on this page only moves the page, so close the dialog first.
  results.addEventListener("click", (event) => {
    if (event.target.closest("a")) dialog.close();
  });

  /** Some words around the first match, with the match marked. */
  function snippet(entry, terms) {
    const span = element("span", "docs-snippet");
    let at = -1;
    let term = "";
    for (const t of terms) {
      const found = entry.lowText.indexOf(t);
      if (found >= 0 && (at < 0 || found < at)) [at, term] = [found, t];
    }
    if (at < 0) {
      span.textContent = entry.text.slice(0, 110) + (entry.text.length > 110 ? "…" : "");
      return span;
    }
    const from = Math.max(0, entry.text.lastIndexOf(" ", Math.max(0, at - 40)) + 1);
    const to = Math.min(entry.text.length, at + term.length + 80);
    span.append(
      (from > 0 ? "…" : "") + entry.text.slice(from, at),
      element("mark", "", entry.text.slice(at, at + term.length)),
      entry.text.slice(at + term.length, to) + (to < entry.text.length ? "…" : ""),
    );
    return span;
  }

  async function search() {
    const query = input.value.trim().toLowerCase();
    const terms = query.split(/\s+/).filter(Boolean);
    if (!terms.length) {
      results.hidden = true;
      results.replaceChildren();
      status.textContent = "";
      return;
    }
    let data;
    try {
      data = await load();
    } catch {
      status.textContent = "Search could not load. Check your connection, then type again.";
      return;
    }
    if (input.value.trim().toLowerCase() !== query) return;
    const hits = [];
    for (const entry of data.entries) {
      let score = 0;
      for (const term of terms) {
        if (entry.lowTitle.includes(term)) score += 10;
        else if (entry.lowText.includes(term)) score += 1;
        else {
          score = 0;
          break;
        }
      }
      if (score) hits.push({ entry, score });
    }
    hits.sort((a, b) => b.score - a.score);
    const shown = hits.slice(0, 24);
    const groups = new Map();
    for (const { entry } of shown) {
      if (!groups.has(entry.page)) groups.set(entry.page, []);
      groups.get(entry.page).push(entry);
    }
    const list = element("ul", "docs-hits");
    for (const [page, entries] of groups) {
      const group = element("li", "docs-hit-page");
      const { title, in: guide } = data.pages[page];
      // The guide too: the member and admin guides share some page names.
      group.append(element("p", "docs-hit-title", title === guide ? title : `${guide} › ${title}`));
      const links = element("ul");
      for (const entry of entries) {
        const link = element("a");
        link.href = `${data.pages[page].url}#${encodeURIComponent(entry.id)}`;
        link.append(element("span", "docs-hit-heading", entry.title), snippet(entry, terms));
        const item = element("li");
        item.append(link);
        links.append(item);
      }
      group.append(links);
      list.append(group);
    }
    results.replaceChildren(list);
    results.hidden = shown.length === 0;
    status.textContent = shown.length
      ? `${hits.length} ${hits.length === 1 ? "match" : "matches"}${hits.length > shown.length ? `, the first ${shown.length} shown` : ""}.`
      : `Nothing matches “${input.value.trim()}”. Try fewer or shorter words.`;
  }

  input.addEventListener("input", search);
  // Enter opens the first result, the arrows walk the results and back up,
  // and Esc closes.
  dialog.addEventListener("keydown", (event) => {
    const links = [...results.querySelectorAll("a")];
    const at = links.indexOf(document.activeElement);
    // Esc closes at once, even with words in the box (a search field's own
    // Esc would only clear them).
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
    } else if (event.key === "Enter" && document.activeElement === input && links[0]) {
      event.preventDefault();
      dialog.close();
      location.href = links[0].href;
    } else if (event.key === "ArrowDown" && links.length) {
      event.preventDefault();
      links[Math.min(at + 1, links.length - 1)].focus();
    } else if (event.key === "ArrowUp" && at >= 0) {
      event.preventDefault();
      (at === 0 ? input : links[at - 1]).focus();
    }
  });
})();
