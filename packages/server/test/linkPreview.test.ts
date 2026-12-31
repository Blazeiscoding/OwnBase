import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  fetchLinkPreview,
  previewLinks,
  readPage,
  PREVIEW_IMAGE_BYTES,
} from "../src/linkPreview.js";
import { getFromUrl, isPrivateAddress } from "../src/outbound.js";

/**
 * Link previews (E2): which links get one, what a page's head says, and the
 * guard every fetch goes through. The pages are served from loopback, which
 * the guard refuses like any private address, so these tests let 127.0.0.1
 * through by hand and nothing else.
 */
const servers: ReturnType<typeof createServer>[] = [];
const onlyLoopback = (address: string) => address !== "127.0.0.1" && isPrivateAddress(address);

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a TCP listener");
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

/** A PNG header naming its size; enough for the server, which never decodes one. */
function png(width: number, height: number, bytes = 64): Buffer {
  const out = Buffer.alloc(Math.max(bytes, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write("IHDR", 12, "ascii");
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

const page = (head: string, body = "") =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

describe("which links get a preview", () => {
  it("takes the first three web addresses, each once, as the app links them", () => {
    expect(
      previewLinks(
        "See https://a.example/one, then <https://b.example/two|the doc> and " +
          "(https://c.example/three) and https://a.example/one again and https://d.example/four",
      ),
    ).toEqual(["https://a.example/one", "https://b.example/two", "https://c.example/three"]);
  });

  it("leaves out code, addresses with a password, links into a workspace, and other schemes", () => {
    expect(
      previewLinks(
        "`https://code.example/inline`\n```\nhttps://code.example/block\n```\n" +
          "https://me:secret@private.example/ http://ownbase.example/#/c/C1/m/M1 " +
          "ftp://files.example/ https://kept.example/page?q=1#part",
      ),
    ).toEqual(["https://kept.example/page?q=1#part"]);
  });
});

describe("what a page says about itself", () => {
  it("prefers Open Graph, then Twitter, then the title and description tags", () => {
    expect(
      readPage(
        page(
          `<title>Plain title</title>
           <meta name="description" content="Plain description">
           <meta property="og:title" content="The &amp; launch &#8212; plan">
           <meta name="twitter:description" content='From "Twitter"'>
           <meta property="og:site_name" content="Example News">
           <meta property="og:image" content="/img/cover.png">`,
        ),
        "https://news.example/story/1",
      ),
    ).toEqual({
      title: "The & launch — plan",
      description: 'From "Twitter"',
      siteName: "Example News",
      imageUrl: "https://news.example/img/cover.png",
    });
    expect(
      readPage(
        page(`<title>
          Only   a <b>title</b>
        </title>`),
        "https://www.plain.example/",
      ),
    ).toEqual({
      title: "Only a title",
      description: "",
      siteName: "plain.example",
      imageUrl: null,
    });
  });

  it("decodes a page's entities once", () => {
    // A page that writes about `&lt;b&gt;` means those characters, not a tag.
    const summary = readPage(
      page(`<meta property="og:title" content="Write &amp;lt;b&amp;gt; for bold">`),
      "https://docs.example/",
    );
    expect(summary?.title).toBe("Write &lt;b&gt; for bold");
  });

  it("reads a hostile 512 KB page in well under 100 ms", () => {
    // Each of these took seconds to minutes when the page was read with
    // regexes that start over at every character, and no request was served
    // meanwhile.
    const size = 512 * 1024;
    const fill = (s: string) => s.repeat(Math.ceil(size / s.length)).slice(0, size);
    const pages = {
      "a head of <meta with no >": `<html><head>${fill("<meta ")}`,
      "a title full of <": `<html><head><title>${fill("<")}</title></head>`,
      "a content value full of <": `<html><head><meta property="og:title" content="${fill("<")}">`,
      "one attribute name filling a tag": `<html><head><meta ${fill("a")}>`,
      "titles that never end": `<html><head>${fill("<title>")}`,
      "title tags with no >": `<html><head>${fill("<title ")}`,
    };
    for (const [name, html] of Object.entries(pages)) {
      const started = performance.now();
      readPage(html, "https://hostile.example/");
      expect(performance.now() - started, name).toBeLessThan(100);
    }
  });

  it("finds a title, a quoted value with > and the first of each attribute as before", () => {
    expect(
      readPage(
        page(
          `<TITLE lang=en>First</title ><title>Second</title>
           <meta name=description content=unquoted-words>
           <meta property="og:site_name" property="ignored" content='Site "One"'>`,
        ),
        "https://x.example/",
      ),
    ).toEqual({
      title: "First",
      description: "unquoted-words",
      siteName: 'Site "One"',
      imageUrl: null,
    });
  });
});

describe("fetching a preview through the guard", () => {
  it("reads a page and keeps its picture, fetched by the server", async () => {
    const base = await serve((req, res) => {
      if (req.url === "/cover.png") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(png(1200, 630));
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        page(`<meta property="og:title" content="Launch day">
              <meta property="og:description" content="Everything ships at noon.">
              <meta property="og:image" content="/cover.png">`),
      );
    });
    const preview = await fetchLinkPreview(`${base}/story`, { blocked: onlyLoopback });
    expect(preview).toMatchObject({
      url: `${base}/story`,
      title: "Launch day",
      description: "Everything ships at noon.",
      siteName: "127.0.0.1",
      image: { type: "image/png", width: 1200, height: 630 },
    });
  });

  it("refuses a private address, given or behind a name, without being told to allow it", async () => {
    const base = await serve((_req, res) => res.end(page("<title>Router admin</title>")));
    const port = new URL(base).port;
    expect(await fetchLinkPreview(`${base}/`)).toBeNull();
    await expect(getFromUrl(`${base}/`, { accept: "text/html" })).rejects.toMatchObject({
      code: "blocked_host",
    });
    await expect(
      getFromUrl(`http://localhost:${port}/`, { accept: "text/html" }),
    ).rejects.toMatchObject({ code: "blocked_host" });
  });

  it("checks every redirect again, so a page cannot hand on a private address", async () => {
    let hops = 0;
    const base = await serve((req, res) => {
      hops++;
      if (req.url === "/to-private") {
        res.writeHead(302, { location: "http://10.255.255.1/admin" });
        res.end();
      } else if (req.url === "/to-metadata") {
        res.writeHead(301, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
      } else if (req.url === "/round") {
        res.writeHead(302, { location: "/round" });
        res.end();
      } else if (req.url === "/to-page") {
        res.writeHead(303, { location: "/final" });
        res.end();
      } else {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(page(`<title>Final</title><meta property="og:image" content="pic.png">`));
      }
    });
    const opts = { accept: "text/html", blocked: onlyLoopback };
    await expect(getFromUrl(`${base}/to-private`, opts)).rejects.toMatchObject({
      code: "blocked_host",
    });
    await expect(getFromUrl(`${base}/to-metadata`, opts)).rejects.toMatchObject({
      code: "blocked_host",
    });
    hops = 0;
    await expect(getFromUrl(`${base}/round`, opts)).rejects.toMatchObject({
      code: "unreachable",
    });
    expect(hops).toBe(4);
    const followed = await getFromUrl(`${base}/to-page`, opts);
    expect(followed).toMatchObject({ status: 200, url: `${base}/final` });
    expect(await fetchLinkPreview(`${base}/to-private`, { blocked: onlyLoopback })).toBeNull();
  });

  it("reads only the start of a long page, and keeps no picture that is too large", async () => {
    const base = await serve((req, res) => {
      if (req.url === "/big.png") {
        res.writeHead(200, { "content-type": "image/png" });
        res.end(png(800, 600, PREVIEW_IMAGE_BYTES + 1));
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        page(
          `<title>Long page</title><meta property="og:image" content="/big.png">`,
          "x".repeat(2_000_000),
        ),
      );
    });
    expect(await fetchLinkPreview(`${base}/long`, { blocked: onlyLoopback })).toMatchObject({
      title: "Long page",
      image: null,
    });
  });
});
