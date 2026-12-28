import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importSlack, type SlackImportOptions } from "../src/import/slackImport.js";
import { isPrivateAddress } from "../src/outbound.js";
import { writeZip } from "./slackFixture.js";

/**
 * `import-slack --fetch-files` against a stand-in for Slack's file server.
 * It is on loopback, which is let through; every other private address is
 * still refused. Waits are noted, not waited.
 */
type Answer = (res: ServerResponse) => void;

const ok: Answer = (res) => res.end("hello world");
const status =
  (code: number, headers: Record<string, string> = {}): Answer =>
  (res) =>
    res.writeHead(code, headers).end();
const busy = (retryAfter?: string) => status(429, retryAfter ? { "retry-after": retryAfter } : {});

let root: string;
let server: Server;
/** What each file answers, in order; the last answer repeats. */
let answers: Record<string, Answer[]>;
let asked: Record<string, number>;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ownbase-slack-downloads-"));
  asked = {};
  server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url!, "http://stand-in").pathname.slice(1));
    const turn = (asked[name] = (asked[name] ?? 0) + 1);
    answers[name]!.at(Math.min(turn, answers[name]!.length) - 1)!(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

/** Imports an export with a message for each file in `answers`, in that order. */
async function run(files: Record<string, Answer[]>, extra: Partial<SlackImportOptions> = {}) {
  answers = files;
  const { port } = server.address() as { port: number };
  const zip = join(root, "export.zip");
  await writeZip(zip, {
    "users.json": [{ id: "U1", name: "alice", profile: { real_name: "Alice" } }],
    "channels.json": [{ id: "C1", name: "general", created: 1704100000, members: ["U1"] }],
    "general/2024-01-01.json": Object.keys(files).map((name, i) => ({
      type: "message",
      user: "U1",
      text: `file ${i}`,
      ts: `${1704100000 + i}.000100`,
      files: [
        {
          id: `F${i}`,
          name,
          url_private_download: `http://127.0.0.1:${port}/${encodeURIComponent(name)}?t=xoxe-secret`,
        },
      ],
    })),
  });
  const waits: number[] = [];
  const lines: string[] = [];
  const result = await importSlack({
    from: zip,
    dataDir: join(root, "workspace"),
    owner: "alice",
    fetchFiles: true,
    guard: { blocked: (address) => address !== "127.0.0.1" && isPrivateAddress(address) },
    wait: async (ms) => void waits.push(ms),
    log: (line) => lines.push(line),
    ...extra,
  });
  return { result, waits, lines };
}

describe("fetching an import's files from Slack", () => {
  it("waits and asks again when Slack refuses for now or the connection drops", async () => {
    const { result, waits, lines } = await run({
      "busy.txt": [busy(), busy(), ok],
      "told.txt": [busy("7"), ok],
      "date.txt": [busy(new Date(Date.now() + 90_000).toUTCString()), ok],
      "hostile.txt": [busy("999999999"), ok],
      "no-wait.txt": [busy("0"), ok],
      "broken.txt": [status(503), ok],
      "dropped.txt": [(res) => res.destroy(), ok],
      "cut.txt": [
        (res) => {
          res.writeHead(200, { "content-length": "11" });
          res.write("hello", () => res.destroy());
        },
        ok,
      ],
    });
    expect(result.counts.files).toBe(8);
    expect(result.skipped).toEqual([]);
    expect(result.missingFiles).toEqual([]);
    const [dated] = waits.splice(3, 1);
    expect(dated).toBeGreaterThan(30_000);
    expect(dated).toBeLessThanOrEqual(90_000);
    expect(waits).toEqual([4000, 8000, 7000, 120_000, 4000, 4000, 4000, 4000]);
    expect(lines[0]).toBe(
      "  Waiting 4 s to ask Slack for busy.txt again, try 2 of 6 (Slack answered 429)",
    );
    expect(lines.join("\n")).not.toContain("xoxe");
  });

  it("asks once for what cannot change, and checks each further try as it did the first", async () => {
    const inside = status(302, { location: "http://10.255.255.1/admin" });
    const { result, waits } = await run(
      {
        "gone\u001b[2J.txt": [status(404)],
        "refused.txt": [status(403)],
        "inside.txt": [inside],
        "round.txt": [status(302, { location: "/round.txt" })],
        "large.txt": [(res) => res.end("x".repeat(101))],
        "inside-later.txt": [busy(), inside],
        "large-later.txt": [busy(), (res) => res.end("x".repeat(101))],
      },
      { limits: { fileBytes: 100 } },
    );
    expect(asked).toEqual({
      "gone\u001b[2J.txt": 1,
      "refused.txt": 1,
      "inside.txt": 1,
      "round.txt": 6, // one try: the first request and five redirects
      "large.txt": 1,
      "inside-later.txt": 2,
      "large-later.txt": 2,
    });
    expect(waits).toEqual([4000, 4000]);
    expect(result.counts.files).toBe(0);
    expect(result.missingFiles.map((f) => f.name)).toEqual([
      "gone [2J.txt",
      "refused.txt",
      "inside.txt",
      "round.txt",
      "large.txt",
      "inside-later.txt",
      "large-later.txt",
    ]);
    expect(result.missingFiles[0]).toMatchObject({
      where: "#general, 2024-01-01",
      reason: "Slack answered 404",
    });
    expect(result.missingFiles[5]!.reason).toMatch(/private address/);
  });

  it("gives the files after a lost one a single try, until one arrives", async () => {
    const { result, waits, lines } = await run({
      "lost.txt": [status(500)],
      "next.txt": [status(500)],
      "arrives.txt": [ok],
      "later.txt": [status(500), ok],
    });
    expect(asked).toEqual({ "lost.txt": 6, "next.txt": 1, "arrives.txt": 1, "later.txt": 2 });
    expect(waits).toEqual([4000, 8000, 16_000, 32_000, 64_000, 4000]);
    expect(result.missingFiles.map((f) => f.name)).toEqual(["lost.txt", "next.txt"]);
    expect(lines).toContain(
      "  Gave up on lost.txt after 6 tries (Slack answered 500). The next files get one try each until one arrives.",
    );
  });

  it("bounds all the waiting together, however long each file is made to wait", async () => {
    const stubborn = [...Array<Answer>(5).fill(busy("86400")), ok];
    const { result, waits } = await run(
      Object.fromEntries(
        Array.from({ length: 60 }, (_, i) => [`${i}.txt`, i % 2 ? [ok] : stubborn]),
      ),
    );
    const waited = waits.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThan(20 * 60_000);
    expect(waited).toBeLessThanOrEqual(30 * 60_000 + 5000 * result.counts.files);
  });
});
