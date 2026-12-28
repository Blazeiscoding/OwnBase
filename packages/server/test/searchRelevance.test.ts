import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseSearchQuery, type Message } from "@ownbase/protocol";
import { openDb } from "../src/db.js";
import { Store } from "../src/store.js";
import { createWorkspaceServer, type WorkspaceServer } from "../src/server.js";
import { SearchStore, readRankCursor } from "../src/search/store.js";

/**
 * Search by relevance (K15): messages with every word come before those with
 * some, then a better match, a newer one, and one in a conversation the reader
 * is in. Pages follow (score, id), so none shows twice or is skipped, also
 * where there are too many matches to score and only the newest are.
 */
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 25, 12);
const defaults = { few: SearchStore.SEARCH_FEW_MATCHES, window: SearchStore.SEARCH_WINDOW };

let directory: string;
let db: DatabaseSync;
let store: Store;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ownbase-search-relevance-"));
  db = openDb(join(directory, "workspace.db"));
  store = new Store(db);
});

afterEach(() => {
  SearchStore.SEARCH_FEW_MATCHES = defaults.few;
  SearchStore.SEARCH_WINDOW = defaults.window;
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function people() {
  const [ana, ben] = ["ana", "ben"].map((handle) =>
    store.people.create({
      handle,
      displayName: handle,
      passwordHash: "",
      salt: "",
      role: "member",
    }),
  );
  const room = (type: "public" | "private" | "dm", name: string, members: string[]) =>
    store.channels.create({ type, name, creatorId: members[0]!, memberIds: members }).id;
  return {
    ana: ana!.id,
    ben: ben!.id,
    room,
  };
}

let next = 0;
/** A message `ago` before NOW; ids follow time, as real ones do. */
function say(channelId: string, userId: string, text: string, ago: number, deleted = false) {
  const at = NOW - ago;
  const id = `M${String(at).padStart(14, "0")}${String(next++).padStart(5, "0")}`;
  db.prepare(
    `INSERT INTO messages (id, channel_id, user_id, text, seq, created_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, channelId, userId, text, next, at, deleted ? at : null);
  return id;
}

function attach(messageId: string, channelId: string, userId: string, name: string) {
  db.prepare(
    `INSERT INTO files (id, channel_id, user_id, message_id, name, mime, size, created_at)
     VALUES (?, ?, ?, ?, ?, 'application/pdf', 1, 0)`,
  ).run(`F${next++}`, channelId, userId, messageId, name);
}

/** One page by relevance, as of NOW. */
function ranked(reader: string, text: string, limit = 50, cursor?: string, channelId?: string) {
  return store.search.relevant(reader, parseSearchQuery(text, { timeZone: "UTC" }), limit, {
    cursor: cursor === undefined ? undefined : readRankCursor(cursor)!,
    channelId,
  });
}

function idsOf(reader: string, text: string, limit = 50, channelId?: string) {
  return ranked(reader, text, limit, undefined, channelId).messages.map((m) => m.id);
}

/** Every page, `size` at a time, following each page's cursor. */
function everyPage(reader: string, text: string, size: number, channelId?: string) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let pages = 0; pages < 1000; pages++) {
    const page = ranked(reader, text, size, cursor, channelId);
    ids.push(...page.messages.map((m) => m.id));
    if (page.nextCursor === null) return ids;
    expect(page.messages).toHaveLength(size);
    cursor = page.nextCursor;
  }
  throw new Error("never ended");
}

describe("search by relevance", () => {
  beforeEach(() => {
    // Every first page measures age from NOW, not from when the test runs.
    const realNow = Date.now;
    Date.now = () => NOW;
    return () => {
      Date.now = realNow;
    };
  });

  it("puts a message with every word above a newer one with only some", () => {
    const { ana, room } = people();
    const engineering = room("public", "engineering", [ana]);
    for (let i = 0; i < 20; i++) say(engineering, ana, `filler ${i}`, (100 + i) * DAY);
    const checklist = say(
      engineering,
      ana,
      "Release checklist for 0.2: tag the release, build the installer",
      60 * DAY,
    );
    // Scored on its own, this one would win: short, the word three times, and new.
    const newer = say(engineering, ana, "Release, release, release!", 60_000);
    const other = say(engineering, ana, "Is the checklist pinned?", 2 * DAY);
    say(engineering, ana, "Lunch on Friday?", 0);

    const ids = idsOf(ana, "release checklist");
    expect(ids).toEqual([checklist, newer, other]);
    // Newest first finds only what has every word, as it always has.
    const parsed = parseSearchQuery("release checklist", { timeZone: "UTC" });
    expect(store.search.search(ana, parsed, 50).map((m) => m.id)).toEqual([checklist]);
  });

  it("never returns a deleted message or one from a conversation the reader cannot see", () => {
    const { ana, ben, room } = people();
    const general = room("public", "general", [ana, ben]);
    const hidden = room("private", "hidden", [ben]);
    const dm = room("dm", "", [ben, ana]);
    const shown = say(general, ben, "roadmap draft", DAY);
    say(general, ben, "roadmap draft final", DAY, true);
    say(hidden, ben, "roadmap draft secret", DAY);
    const direct = say(dm, ben, "roadmap", DAY);
    expect(idsOf(ana, "roadmap draft").sort()).toEqual([shown, direct].sort());
    expect(idsOf(ana, "roadmap draft", 50, general)).toEqual([shown]);
  });

  describe("pages", () => {
    /** Messages enough for every run, written in an order their ids do not follow. */
    function seed() {
      const { ana, ben, room } = people();
      const general = room("public", "general", [ana, ben]);
      const small = room("public", "small", [ben]);
      const hidden = room("private", "hidden", [ben]);
      const where = [general, general, small, hidden];
      const order = Array.from({ length: 400 }, (_, i) => i);
      let rng = 9;
      const random = () => (rng = (rng * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      for (const n of order) {
        const words = [`message ${n}`];
        if (n % 3 !== 0) words.push("common");
        if (n % 4 === 0) words.push("deploy");
        if (n % 11 === 0) words.push("deploy deploy");
        const channel = where[n % where.length]!;
        const id = say(channel, n % 2 ? ana : ben, words.join(" "), (400 - n) * 3_600_000);
        if (n % 13 === 0) attach(id, channel, ana, `common deploy ${n}.pdf`);
        if (n % 17 === 0) attach(id, channel, ana, `scan ${n}.pdf`);
      }
      return { ana, ben, small };
    }

    /** Every match one query over all of them finds, by the rules, in no order. */
    function expected(reader: string, text: string) {
      const page = idsOf(reader, text, 10_000);
      expect(new Set(page).size).toBe(page.length);
      return page;
    }

    it("never repeat or skip a result, whatever their size", () => {
      const { ana, ben, small } = seed();
      for (const reader of [ana, ben])
        for (const text of ["common", "deploy", "common deploy", "deploy common", "nothing"]) {
          const all = expected(reader, text);
          for (const size of [1, 7, 50])
            expect(everyPage(reader, text, size), `${text}, ${size} a page`).toEqual(all);
          expect(everyPage(reader, text, 5, small), `${text} in one channel`).toEqual(
            idsOf(reader, text, 10_000, small),
          );
        }
    });

    it("score only the newest when there are too many matches, and still never repeat or skip", () => {
      const { ana, ben } = seed();
      const unbounded = new Set(expected(ana, "common deploy"));
      SearchStore.SEARCH_FEW_MATCHES = 10;
      SearchStore.SEARCH_WINDOW = 60;
      for (const reader of [ana, ben])
        for (const text of ["common", "deploy", "common deploy"]) {
          const all = expected(reader, text);
          for (const size of [1, 7, 50])
            expect(everyPage(reader, text, size), `${text}, ${size} a page`).toEqual(all);
        }
      // Every message with both words is still found, the older ones after
      // the newest; only older ones with one word are left out.
      const bounded = expected(ana, "common deploy");
      const both = store.search
        .search(ana, parseSearchQuery("common deploy", { timeZone: "UTC" }), 10_000)
        .map((m) => m.id);
      expect(bounded.slice(0, both.length).sort()).toEqual([...both].sort());
      expect(bounded.length).toBeLessThan(unbounded.size);
      for (const id of bounded) expect(unbounded.has(id)).toBe(true);
    });

    // A file type only leaves results out: what stays is scored and ordered as
    // it was. 55 messages have a file, so the older ones are read from the
    // files with a limit of 60, and by walking the messages with 10.
    it.each([60, 10])("keep their order with a file type, at a limit of %i", (few) => {
      const { ana, ben } = seed();
      SearchStore.SEARCH_WINDOW = 60;
      const withFile = new Set(
        (db.prepare("SELECT DISTINCT message_id AS id FROM files").all() as { id: string }[]).map(
          (row) => row.id,
        ),
      );
      const secret = new Set(
        (
          db
            .prepare(
              "SELECT m.id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE c.name = 'hidden'",
            )
            .all() as { id: string }[]
        ).map((row) => row.id),
      );
      SearchStore.SEARCH_FEW_MATCHES = few;
      for (const reader of [ana, ben])
        for (const text of ["common", "deploy", "common deploy", "deploy common"]) {
          const all = expected(reader, text).filter((id) => withFile.has(id));
          expect(all.length).toBeGreaterThan(0);
          for (const size of [1, 7, 50])
            expect(everyPage(reader, `${text} type:pdf`, size), `${text}, ${size}`).toEqual(all);
          expect(all.some((id) => secret.has(id))).toBe(reader === ben);
        }
    });
  });
});

describe("the search route's order", () => {
  let server: WorkspaceServer;
  let base: string;
  let token: string;

  beforeEach(async () => {
    server = await createWorkspaceServer({
      dataDir: ":memory:",
      host: "127.0.0.1",
      port: 0,
      mdns: false,
    });
    base = `http://127.0.0.1:${server.port}`;
    const res = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle: "owner", displayName: "Owner", password: "password123" }),
    });
    token = ((await res.json()) as { token: string }).token;
  });

  afterEach(async () => {
    await server.stop();
  });

  async function post(text: string) {
    const channelId = server.store.channels.byName("general")!.id;
    const res = await fetch(`${base}/api/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    return ((await res.json()) as { message: Message }).message.id;
  }

  async function search(params: Record<string, string>) {
    const res = await fetch(`${base}/api/search?${new URLSearchParams({ tz: "UTC", ...params })}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      status: res.status,
      body: (await res.json()) as {
        messages: Message[];
        nextCursor: string | null;
        error?: string;
      },
    };
  }

  it("is newest first unless asked otherwise, and best match first when asked", async () => {
    const checklist = await post("Release checklist for 0.2: tag the release");
    const notes = await post("The release notes are up");
    const pinned = await post("Is the checklist pinned?");
    const ids = async (params: Record<string, string>) =>
      (await search(params)).body.messages.map((m) => m.id);

    expect(await ids({ q: "release" })).toEqual([notes, checklist]);
    expect(await ids({ q: "release", sort: "oldest" })).toEqual([checklist, notes]);
    expect(await ids({ q: "release checklist", sort: "newest" })).toEqual([checklist]);
    const best = await ids({ q: "release checklist", sort: "relevant" });
    expect(best[0]).toBe(checklist);
    expect(best.slice(1).sort()).toEqual([notes, pinned].sort());
    // Filters alone have nothing to rank by: newest first.
    expect(await ids({ q: "from:@owner", sort: "relevant" })).toEqual(
      expect.arrayContaining([pinned, notes, checklist]),
    );
    expect((await ids({ q: "from:@owner", sort: "relevant" })).slice(0, 3)).toEqual([
      pinned,
      notes,
      checklist,
    ]);
    expect((await search({ q: "release", sort: "sideways" })).status).toBe(400);
  });
});
