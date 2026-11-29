import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { COPIED, GUIDES, buildSite, renderMarkdown } from "./generate-docs-site.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = resolve(root, "scripts/generate-docs-site.mjs");
const read = (path) => readFileSync(resolve(root, path), "utf8").replace(/\r\n/g, "\n");

// What the generator makes from this checkout now, not the copy in
// apps/docs: that one lags between rebuilds on main.
const site = buildSite(root);
const pages = [...site].filter(([path]) => path.endsWith(".html"));
const urlOf = (path) => `/${path.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "")}`;
const byUrl = new Map(pages.map(([path, html]) => [urlOf(path), html]));
const idsOf = (html) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
// One pass, so "&amp;quot;" comes back as "&quot;", not as a quote.
const decode = (text) => text.replace(/&(amp|quot);/g, (_, e) => (e === "amp" ? "&" : '"'));
/** A guide's title, its one # heading. */
const byFolder = (folder) =>
  /^# (.+)$/m.exec(read(GUIDES.find((guide) => guide.folder === folder).source))[1];

test("renders what the guides use", () => {
  const html = renderMarkdown(
    [
      "# Title",
      "",
      "A paragraph with `code`, **bold**, _emphasis_ and a [link](https://example.org/a_b).",
      "",
      "- one",
      "  carried on",
      "- two",
      "  - nested",
      "",
      "1. first",
      "2. second",
      "",
      "> quoted",
      "",
      "| Left | Middle | Right |",
      "| ---- | ------ | ----: |",
      "| `a|b` | 2 |",
      "",
      "```sh",
      "echo <hi> && exit",
      "```",
      "",
      "## A plan's members",
      "## A plan's members",
    ].join("\n"),
  );
  assert.match(html, /<h1 id="title">Title<\/h1>/);
  assert.match(html, /<code>code<\/code>, <strong>bold<\/strong>, <em>emphasis<\/em>/);
  assert.match(html, /<a href="https:\/\/example.org\/a_b">link<\/a>/);
  assert.match(
    html,
    /<ul>\n<li>one\ncarried on<\/li>\n<li>two\n<ul>\n<li>nested<\/li>\n<\/ul><\/li>\n<\/ul>/,
  );
  assert.match(html, /<ol>\n<li>first<\/li>\n<li>second<\/li>\n<\/ol>/);
  assert.match(html, /<blockquote>\n<p>quoted<\/p>\n<\/blockquote>/);
  // GitHub splits table cells on every unescaped pipe, even inside code.
  assert.match(html, /<th class="align-right">Right<\/th>/);
  assert.match(html, /<td>`a<\/td><td>b`<\/td><td class="align-right">2<\/td>/);
  assert.match(
    html,
    /<pre tabindex="0"><code class="language-sh">echo &lt;hi&gt; &amp;&amp; exit<\/code><\/pre>/,
  );
  assert.match(html, /<h2 id="a-plans-members">[^]*<h2 id="a-plans-members-1">/);
});

test("escapes what it writes", () => {
  const html = renderMarkdown(
    'Text with 5 < 6 & "quotes" and `<script>alert(1)</script>`, and [x](https://example.org/"onmouseover=alert).',
  );
  assert.ok(!html.includes("<script"));
  assert.ok(!/ on\w+=/.test(html.replace(/&quot;/g, "")));
  assert.match(html, /5 &lt; 6 &amp; &quot;quotes&quot;/);
  assert.match(html, /href="https:\/\/example.org\/&quot;onmouseover=alert"/);
});

test("refuses Markdown it does not handle, naming the line", () => {
  const refused = {
    "raw HTML": "a <b>bold</b> word",
    "an HTML block": "<div>\nhi\n</div>",
    "an image": "![a cabin](cabin.png)",
    "a diagram inside a sentence": "see ![roles](diagrams/roles.svg) here",
    "a dark diagram by itself": "![roles](diagrams/roles-dark.svg)",
    "a diagram in a list": "- ![roles](diagrams/roles.svg)",
    "a reference link": "[a link][ref]",
    "a link definition": "[ref]: https://example.org",
    "a footnote": "words[^1]",
    "an entity": "a &mdash; b",
    strikethrough: "~~gone~~",
    "an indented code block": "    code",
    "a setext heading": "Title\n=====",
    "a horizontal rule": "---",
    "a * bullet": "* item",
    "a task list": "- [ ] todo",
    "a fence that never closes": "```sh\necho",
    "a ~~~ fence": "~~~\ncode\n~~~",
    "a table that is not one": "| a | b |\nnot a delimiter",
    "a ragged table": "| a | b |\n| - | - |\n| 1 |",
    "a hidden line break": "one  \ntwo",
    "a javascript: link": "[x](javascript:alert(1))",
    "a link with a title": '[x](https://example.org "title")',
    "a multi-line HTML comment": "<!--\nhidden\n-->",
  };
  for (const [what, markdown] of Object.entries(refused))
    assert.throws(() => renderMarkdown(`ok\n\n${markdown}`), /^Error: test\.md:[345]: /, what);
});

test("a numbered item starts the next item, not the item above", () => {
  const html = renderMarkdown("1. first\n2. second\n3. third");
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
});

test("every heading anchor in the guides exists on the site", () => {
  for (const guide of GUIDES) {
    // The whole file's anchors, as GitHub gives them.
    const anchors = [...renderMarkdown(read(guide.source)).matchAll(/<h\d id="([^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(anchors.length > 10, `${guide.source} has headings`);
    const ids = new Set(
      pages
        .filter(([path]) => path.startsWith(`${guide.folder}/`))
        .flatMap(([, html]) => [...idsOf(html)]),
    );
    for (const anchor of anchors)
      assert.ok(ids.has(anchor), `${guide.source}#${anchor} is on no page`);
  }
});

test("every link the README makes into the guides names a heading that exists", () => {
  const readme = read("README.md");
  const anchors = new Map(
    GUIDES.map((guide) => [
      guide.source,
      new Set(
        [...renderMarkdown(read(guide.source)).matchAll(/<h\d id="([^"]+)"/g)].map((m) => m[1]),
      ),
    ]),
  );
  const links = [...readme.matchAll(/\]\((docs\/[A-Z]+\.md)#([^)]+)\)/g)];
  assert.ok(links.length > 10);
  for (const [, file, anchor] of links)
    assert.ok(
      anchors.get(file)?.has(anchor),
      `README links to ${file}#${anchor}, which is not a heading`,
    );
});

test("every link between docs pages reaches a page and a heading on it", () => {
  for (const [path, html] of pages) {
    // Links to pages; what a page loads is checked below.
    for (const [, href] of html.matchAll(/<a [^>]*href="(\/[^"]*)"/g)) {
      const [url, id] = decode(href).split("#");
      assert.ok(byUrl.has(url), `${path} links to ${url}, which is no page`);
      if (id)
        assert.ok(
          idsOf(byUrl.get(url)).has(id),
          `${path} links to ${url}#${id}, which is no heading`,
        );
    }
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g))
      assert.ok(
        idsOf(html).has(decode(id)),
        `${path} links to #${id} on itself, which is no heading`,
      );
  }
});

test("each search result leads to its heading", () => {
  const { pages: indexed, entries } = JSON.parse(site.get("search.json"));
  assert.ok(entries.length > 50);
  for (const [page, id, title] of entries) {
    const html = byUrl.get(indexed[page].url);
    assert.ok(html, `the index names ${indexed[page].url}, which is no page`);
    assert.ok(
      idsOf(html).has(id),
      `the index sends "${title}" to #${id}, which is not on its page`,
    );
  }
});

test("the sidebar shows one guide: the picker names all four, the tree only that one", () => {
  const titles = GUIDES.map((guide) => byFolder(guide.folder));
  for (const [path, html] of pages) {
    const folder = path.includes("/") ? path.split("/")[0] : null;
    // The picker: every guide in order, this page's guide marked and shown.
    const menu = /<ul class="docs-pick-menu">([^]*?)<\/ul>/.exec(html)[1];
    const picks = [
      ...menu.matchAll(
        /<li><a href="([^"]+)"( aria-current="true")?>[^]*?<span class="docs-pick-text"><span>([^<]+)</g,
      ),
    ];
    assert.deepEqual(
      picks.map((m) => m[3]),
      titles,
      `${path} picker`,
    );
    assert.deepEqual(
      picks.filter((m) => m[2]).map((m) => m[1]),
      folder ? [`/${folder}/`] : [],
      `${path} marks its guide`,
    );
    const shown = /<summary aria-label="Choose a guide">[^]*?<span>([^<]+)</.exec(html)[1];
    assert.equal(shown, folder ? byFolder(folder) : "All guides", `${path} shows its guide`);
    // The tree: that guide's pages only, or the guides where there is none.
    const tree = /<ul class="docs-tree">([^]*)<\/ul>\s*<\/nav>/.exec(html)[1];
    const hrefs = [...tree.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    if (!folder) {
      assert.deepEqual(
        hrefs,
        GUIDES.map((guide) => `/${guide.folder}/`),
        `${path} tree`,
      );
      continue;
    }
    assert.ok(
      hrefs.every((href) => href.startsWith(`/${folder}/`)),
      `${path} tree`,
    );
    assert.equal(
      hrefs.length,
      GUIDES.find((g) => g.folder === folder).groups.flatMap(([, s]) => s).length + 1,
    );
    // A section page unfolds the one group holding its row; an overview, none.
    const groups = [...tree.matchAll(/<details class="docs-group" open>([^]*?)<\/details>/g)];
    const section = !path.endsWith("index.html");
    assert.equal(groups.length, section ? 1 : 0, `${path} unfolds ${groups.length} groups`);
    if (section) assert.match(groups[0][1], /aria-current="page"/, `${path} marks its row`);
    // The breadcrumb names the guide and, on a section page, its group.
    const crumb = /<nav class="docs-crumb"[^]*?<\/nav>/.exec(html)[0];
    assert.ok(crumb.includes(`>${byFolder(folder)}</a>`), `${path} crumb`);
    if (section)
      assert.match(crumb, /<span>[^<]+<\/span><\/nav>$/, `${path} crumb names its group`);
  }
});

test("every section is in exactly one small group, and the groups set the order", () => {
  for (const guide of GUIDES) {
    const headings = [...read(guide.source).matchAll(/^## (.+)$/gm)].length;
    const grouped = guide.groups.flatMap(([, slugs]) => slugs);
    assert.equal(grouped.length, headings, `${guide.source}: ${grouped.length} of ${headings}`);
    assert.equal(new Set(grouped).size, grouped.length, `${guide.source}: a section twice`);
    for (const [title, slugs] of guide.groups)
      assert.ok(slugs.length <= 7, `${guide.source}: "${title}" has ${slugs.length} sections`);
    // Next on each page leads to the next section in group order.
    const index = byUrl.get(`/${guide.folder}/`);
    let at = index;
    for (const slug of grouped) {
      const next = /<a class="docs-next" href="([^"]+)"/.exec(at)?.[1];
      assert.equal(next, `/${guide.folder}/${slug}`, `${guide.folder}: Next leads to ${next}`);
      at = byUrl.get(next);
    }
  }
  // A section in no group fails the build, naming it.
  const missing = GUIDES[0].groups.map(([title, slugs]) => [title, [...slugs]]);
  missing[0][1].pop();
  const saved = GUIDES[0].groups;
  GUIDES[0].groups = missing;
  try {
    assert.throws(() => buildSite(root), /is in no group: add "finding-your-way-around"/);
  } finally {
    GUIDES[0].groups = saved;
  }
});

test("the pages need nothing the site's content security policy refuses", () => {
  for (const [path, html] of pages) {
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), `${path} has an inline script`);
    assert.ok(!/<style|\sstyle=/.test(html), `${path} has an inline style`);
    assert.ok(!/\son[a-z]+=/.test(html), `${path} has an inline event handler`);
  }
});

test("every file a page loads is part of the docs site", () => {
  for (const [path, html] of pages) {
    const loads = [
      ...html.matchAll(/<(?:link|script)[^>]* (?:href|src)="(\/[^"]+)"/g),
      ...html.matchAll(/<img[^>]* src="(\/[^"]+)"/g),
      ...html.matchAll(/data-search="(\/[^"]+)"/g),
    ].map((m) => m[1].replace(/\?.*$/, "").slice(1));
    assert.ok(loads.includes("site.css") && loads.includes("search.json"), path);
    for (const file of loads) assert.ok(site.has(file), `${path} loads /${file}, which is missing`);
  }
  // The style sheet's own fonts, too.
  for (const [, font] of site.get("site.css").matchAll(/url\("([^"]+)"\)/g))
    assert.ok(site.has(font), `site.css loads ${font}, which is missing`);
  // Copies are byte for byte, fonts included.
  for (const [to, from] of COPIED)
    if (to.endsWith(".woff2")) assert.ok(readFileSync(resolve(root, from)).equals(site.get(to)));
});

test("each diagram comes in both themes, sized, and loads only when shown", () => {
  const figures = pages.flatMap(([path, html]) =>
    [...html.matchAll(/<figure class="doc-figure">(.*?)<\/figure>/g)].map((m) => [path, m[1]]),
  );
  assert.ok(figures.length > 0, "the guides have diagrams");
  for (const [path, figure] of figures) {
    const imgs = [...figure.matchAll(/<img ([^>]*)\/>/g)].map((m) => m[1]);
    assert.deepEqual(
      imgs.map((img) => /class="doc-figure-(\w+)"/.exec(img)?.[1]),
      ["light", "dark"],
      path,
    );
    const light = /src="\/(diagrams\/[a-z0-9-]+)\.svg\?v=/.exec(imgs[0])?.[1];
    assert.ok(light && imgs[1].includes(`src="/${light}-dark.svg?v=`), path);
    for (const img of imgs) {
      assert.match(img, /alt="[^"]{20,}"/, `${path}: a diagram says what it shows`);
      assert.match(img, /width="\d[\d.]*" height="\d[\d.]*" loading="lazy"/, path);
    }
    // Each SVG draws in its own fonts; an <img> could load nothing else.
    for (const file of [`${light}.svg`, `${light}-dark.svg`])
      assert.ok(!/(?:href|url\()\s*["']?(?!data:|#)/.test(site.get(file)), `${file} loads a file`);
  }
});

const xmlLocs = (xml) => {
  assert.match(
    xml,
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">\n/,
  );
  assert.ok(xml.endsWith("</urlset>\n"));
  // Well formed: every <url> holds one <loc> and nothing else.
  const body = xml.split("\n").slice(2, -2);
  for (const line of body) assert.match(line, /^ {2}<url><loc>https:\/\/[^<&]*<\/loc><\/url>$/);
  const locs = body.map((line) => line.replace(/^ {2}<url><loc>|<\/loc><\/url>$/g, ""));
  assert.equal(new Set(locs).size, locs.length, "no address twice");
  return locs;
};
const canonical = (html) => /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];

test("the docs sitemap lists every docs page once, by its canonical address", () => {
  const locs = xmlLocs(site.get("sitemap.xml"));
  const expected = pages.filter(([path]) => path !== "404.html").map(([, html]) => canonical(html));
  assert.ok(expected.every(Boolean), "every page but the 404 has a canonical link");
  assert.equal(canonical(site.get("404.html")), undefined);
  assert.deepEqual([...locs].sort(), [...expected].sort());
  assert.equal(locs[0], "https://docs.ownbase.site/");
  assert.ok(new Set(locs).has("https://docs.ownbase.site/hosting/guests"));
  assert.match(site.get("robots.txt"), /^Sitemap: https:\/\/docs\.ownbase\.site\/sitemap\.xml$/m);
});

test("the landing page's sitemap lists its own pages, and old docs links redirect", () => {
  const locs = xmlLocs(read("apps/site/sitemap.xml"));
  assert.deepEqual(locs, [
    canonical(read("apps/site/index.html")),
    canonical(read("apps/site/host.html")),
  ]);
  // ownbase.site/docs/<path> was the page docs.ownbase.site/<path> is now.
  const rules = read("apps/site/_redirects")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(/\s+/));
  assert.deepEqual(rules, [
    ["/docs", "https://docs.ownbase.site/", "301"],
    ["/docs/*", "https://docs.ownbase.site/:splat", "301"],
  ]);
  for (const [, html] of pages.filter(([path]) => path !== "404.html"))
    assert.ok(canonical(html).startsWith("https://docs.ownbase.site/"));
});

test("--check passes on what it wrote and fails on a stale, missing or extra file", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "ownbase-docs-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    execFileSync(process.execPath, [script, "--out", dir, ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  run();
  assert.match(run("--check"), /current/);
  const page = join(dir, "hosting", "guests.html");
  const original = readFileSync(page, "utf8");
  writeFileSync(page, original.replace("Guests", "Visitors"));
  assert.throws(() => run("--check"), /stale[^]*hosting\/guests\.html/);
  rmSync(page);
  assert.throws(() => run("--check"), /hosting\/guests\.html/);
  run();
  writeFileSync(join(dir, "hosting", "old-section.html"), "gone");
  assert.throws(() => run("--check"), /hosting\/old-section\.html/);
  run();
  assert.match(run("--check"), /current/);
});

test("--check fails on a changed copy: a font, the sitemap, the headers", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "ownbase-docs-copies-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    execFileSync(process.execPath, [script, "--out", dir, ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  run();
  assert.match(run("--check"), /current/);
  const font = join(dir, "fonts", "onest-latin-wght-normal.woff2");
  const bytes = readFileSync(font);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(font, bytes);
  assert.throws(() => run("--check"), /stale[^]*fonts\/onest-latin-wght-normal\.woff2/);
  run();
  writeFileSync(join(dir, "sitemap.xml"), "<urlset/>");
  assert.throws(() => run("--check"), /stale[^]*sitemap\.xml/);
  rmSync(join(dir, "_headers"));
  assert.throws(() => run("--check"), /_headers/);
  run();
  assert.match(run("--check"), /current/);
});
